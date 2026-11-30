import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import sharp from 'sharp';

process.env.JWT_SECRET = 'unit-test-secret-that-is-long-enough-123456';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:5432/test';
process.env.REDIS_URL = 'redis://127.0.0.1:6379';

const [{ createAuthController, validateRegistrationInput }, { createAuthenticate }, limiterModule, taskModule, executionModule, bcrypt, redisModule] =
  await Promise.all([
    import('../src/controllers/authController.js'),
    import('../src/middleware/authMiddleware.js'),
    import('../src/middleware/rateLimitMiddleware.js'),
    import('../src/controllers/taskController.js'),
    import('../src/worker/taskExecution.js'),
    import('bcrypt'),
    import('../src/config/redis.js'),
  ]);
const { redisConnection } = redisModule;
redisConnection.disconnect();

after(() => redisConnection.disconnect());

const makeResponse = () => ({
  statusCode: null,
  body: null,
  headers: {},
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
  set(name, value) {
    this.headers[name] = value;
    return this;
  },
  send() {
    return this;
  },
});

test('registration validation rejects malformed bodies and bcrypt-truncated passwords', () => {
  assert.match(validateRegistrationInput(null), /required/);
  assert.match(validateRegistrationInput({ username: 'ab', email: 'bad', password: 'short' }), /Username/);
  assert.match(
    validateRegistrationInput({ username: 'valid_name', email: 'ok@example.com', password: 'a'.repeat(73) }),
    /72 UTF-8 bytes/,
  );
  assert.equal(
    validateRegistrationInput({ username: 'valid_name', email: 'ok@example.com', password: 'a-secure-passphrase' }),
    null,
  );
});

test('registration stores a bcrypt hash and a one-way session token hash', async () => {
  const rows = { users: [], sessions: [] };
  const UserModel = {
    findOne: async () => null,
    create: async (attributes) => {
      const user = { ...attributes, id: 12, save: async () => {} };
      rows.users.push(user);
      return user;
    },
  };
  const SessionModel = {
    destroy: async () => {},
    create: async (session) => rows.sessions.push(session),
  };
  const controller = createAuthController({
    UserModel,
    SessionModel,
    jwtSecret: process.env.JWT_SECRET,
    tokenService: { sign: () => 'raw-test-token' },
    adminInviteCode: null,
  });
  const res = makeResponse();

  await controller.registerUser(
    {
      body: { username: ' tester ', email: 'TEST@example.com', password: 'correct horse battery staple' },
      get: () => 'test-agent',
      ip: '127.0.0.1',
    },
    res,
  );

  assert.equal(res.statusCode, 201);
  assert.notEqual(rows.users[0].password, 'correct horse battery staple');
  assert.equal(await bcrypt.compare('correct horse battery staple', rows.users[0].password), true);
  assert.equal(rows.sessions[0].token, createHash('sha256').update('raw-test-token').digest('hex'));
  assert.equal(res.body.token, 'raw-test-token');
});

test('login rejects invalid credentials without creating a session', async () => {
  const controller = createAuthController({
    UserModel: { findOne: async () => null },
    SessionModel: { create: async () => assert.fail('session must not be created') },
    tokenService: { sign: () => assert.fail('token must not be issued') },
  });
  const res = makeResponse();

  await controller.loginUser({ body: { username: 'missing', password: 'valid-length-password' } }, res);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.message, 'Invalid credentials.');
});

test('login issues a token only after password verification and persists a hashed session', async () => {
  const hash = await bcrypt.hash('correct horse battery staple', 4);
  const user = {
    id: 8,
    username: 'login_user',
    email: 'login@example.com',
    role: 'user',
    password: hash,
    save: async () => {},
  };
  const sessions = [];
  const controller = createAuthController({
    UserModel: { findOne: async () => user },
    SessionModel: {
      destroy: async () => {},
      create: async (session) => sessions.push(session),
    },
    tokenService: { sign: () => 'new-login-token' },
  });
  const res = makeResponse();

  await controller.loginUser(
    { body: { username: ' login_user ', password: 'correct horse battery staple' }, get: () => null, ip: '127.0.0.1' },
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.token, 'new-login-token');
  assert.equal(sessions[0].token, createHash('sha256').update('new-login-token').digest('hex'));
});

test('registration and immediate login produce distinct session tokens', async () => {
  const signedPayloads = [];
  const sessions = [];
  let user;
  const controller = createAuthController({
    UserModel: {
      findOne: async () => user,
      create: async (attributes) => {
        user = { ...attributes, id: 21, save: async () => {} };
        return user;
      },
    },
    SessionModel: {
      destroy: async () => {},
      create: async (session) => sessions.push(session),
    },
    passwordHasher: {
      hash: async () => 'hashed-password',
      compare: async () => true,
    },
    tokenService: {
      sign: (payload) => {
        signedPayloads.push(payload);
        return `test-token-${payload.jti}`;
      },
    },
    jwtSecret: process.env.JWT_SECRET,
    adminInviteCode: null,
  });
  const request = {
    get: () => 'test-agent',
    ip: '127.0.0.1',
  };
  const registration = makeResponse();
  await controller.registerUser(
    {
      ...request,
      body: {
        username: 'immediate_login',
        email: 'immediate-login@example.com',
        password: 'correct horse battery staple',
      },
    },
    registration,
  );
  const login = makeResponse();
  await controller.loginUser(
    {
      ...request,
      body: { username: 'immediate_login', password: 'correct horse battery staple' },
    },
    login,
  );

  assert.equal(registration.statusCode, 201);
  assert.equal(login.statusCode, 200);
  assert.notEqual(signedPayloads[0].jti, signedPayloads[1].jti);
  assert.notEqual(registration.body.token, login.body.token);
  assert.notEqual(sessions[0].token, sessions[1].token);
});

test('authentication requires a valid JWT and a live database session', async () => {
  let sessionLookups = 0;
  const middleware = createAuthenticate({
    jwtSecret: process.env.JWT_SECRET,
    tokenService: {
      verify: (_token, _secret, options) => {
        assert.deepEqual(options.algorithms, ['HS256']);
        return { sub: 5 };
      },
    },
    SessionModel: {
      findOne: async () => {
        sessionLookups += 1;
        return { token: 'hashed-token', update: async () => {} };
      },
    },
    UserModel: {
      findByPk: async () => ({ id: 5, username: 'user5', email: 'user5@example.com', role: 'user' }),
    },
  });
  const req = { headers: { authorization: 'Bearer supplied-token' } };
  const res = makeResponse();
  let nextCalled = false;

  await middleware(req, res, () => {
    nextCalled = true;
  });

  assert.equal(sessionLookups, 1);
  assert.equal(nextCalled, true);
  assert.equal(req.user.id, 5);
  assert.equal(req.token, 'supplied-token');
});

test('authentication rejects invalid JWTs and expired or revoked sessions', async () => {
  let lookups = 0;
  const invalidTokenMiddleware = createAuthenticate({
    tokenService: { verify: () => { const error = new Error('expired'); error.name = 'TokenExpiredError'; throw error; } },
    SessionModel: { findOne: async () => { lookups += 1; } },
  });
  const invalidResponse = makeResponse();
  await invalidTokenMiddleware({ headers: { authorization: 'Bearer expired' } }, invalidResponse, () => {});
  assert.equal(invalidResponse.statusCode, 401);
  assert.equal(lookups, 0);

  const noSessionMiddleware = createAuthenticate({
    tokenService: { verify: () => ({ sub: 5 }) },
    SessionModel: { findOne: async () => null },
    UserModel: { findByPk: async () => assert.fail('user lookup must not run') },
  });
  const noSessionResponse = makeResponse();
  await noSessionMiddleware({ headers: { authorization: 'Bearer revoked' } }, noSessionResponse, () => {});
  assert.equal(noSessionResponse.statusCode, 401);
});

test('authentication fails closed when the session store is unavailable', async () => {
  const middleware = createAuthenticate({
    jwtSecret: process.env.JWT_SECRET,
    tokenService: { verify: () => ({ sub: 5 }) },
    SessionModel: { findOne: async () => { throw new Error('database unavailable'); } },
    UserModel: { findByPk: async () => assert.fail('user lookup must not run') },
  });
  const res = makeResponse();

  await middleware({ headers: { authorization: 'Bearer valid-shaped-token' } }, res, () => {});

  assert.equal(res.statusCode, 503);
});

test('rate limiter sets a bounded window and rejects the request over quota', async () => {
  let count = 0;
  const limiter = limiterModule.createRedisRateLimiter({
    windowSeconds: 30,
    maxRequests: 2,
    keyPrefix: 'test',
    redis: {
      eval: async (script, keyCount, key, ttl) => {
        assert.match(script, /EXPIRE/);
        assert.equal(keyCount, 1);
        assert.match(key, /ratelimit:test:127\.0\.0\.1/);
        assert.equal(ttl, 30);
        count += 1;
        return count;
      },
    },
  });
  let passed = 0;
  const next = () => { passed += 1; };
  const req = { ip: '127.0.0.1' };
  const res = makeResponse();

  await limiter(req, res, next);
  await limiter(req, res, next);
  await limiter(req, res, next);

  assert.equal(passed, 2);
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers['Retry-After'], '30');
});

test('rate limiter fails closed when Redis is unavailable', async () => {
  const limiter = limiterModule.createRedisRateLimiter({
    windowSeconds: 30,
    maxRequests: 2,
    keyPrefix: 'test',
    redis: { eval: async () => { throw new Error('offline'); } },
  });
  const res = makeResponse();
  let passed = false;

  await limiter({ ip: '127.0.0.1' }, res, () => { passed = true; });

  assert.equal(passed, false);
  assert.equal(res.statusCode, 503);
});
test('task lookup enforces owner scoping and result paths cannot escape their directory', async () => {
  const records = [{ id: 9, userId: 2 }, { id: 9, userId: 3 }];
  const model = {
    findOne: async ({ where }) => records.find((row) => row.id === where.id && row.userId === where.userId) || null,
  };

  assert.deepEqual(await taskModule.findOwnedTask(model, 9, 2), { id: 9, userId: 2 });
  assert.equal(await taskModule.findOwnedTask(model, 9, 4), null);
  assert.equal(taskModule.isPathWithinDirectory('C:\\data\\results\\image.png', 'C:\\data\\results'), true);
  assert.equal(taskModule.isPathWithinDirectory('C:\\data\\secret.png', 'C:\\data\\results'), false);
  assert.equal(taskModule.isPathWithinDirectory('C:\\data\\results-old\\image.png', 'C:\\data\\results'), false);
});

test('task lookup rejects malformed and out-of-range IDs before querying the database', async () => {
  let queries = 0;
  const model = {
    findOne: async () => {
      queries += 1;
      return null;
    },
  };

  for (const id of ['not-an-id', '0', '-1', '1.2', '2147483648', '999999999999999999999']) {
    assert.equal(taskModule.isValidTaskId(id), false, `${id} must be rejected`);
    assert.equal(await taskModule.findOwnedTask(model, id, 1), null);
  }
  assert.equal(taskModule.isValidTaskId('2147483647'), true);
  assert.equal(queries, 0);
});

test('task scale parsing rejects prefixes and unsupported values', () => {
  assert.equal(taskModule.resolveScale('3'), 3);
  assert.throws(() => taskModule.resolveScale('2junk'), /Scale must be/);
  assert.throws(() => taskModule.resolveScale(5), /Scale must be/);
});

test('task creation removes the upload and task record when queue insertion fails', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'website-task-create-'));
  const filePath = path.join(directory, 'input.png');
  await sharp({ create: { width: 16, height: 16, channels: 3, background: '#336699' } }).png().toFile(filePath);
  let destroyed = false;
  const taskModel = {
    count: async () => 0,
    create: async (attributes) => ({
      ...attributes,
      id: 21,
      createdAt: new Date(),
      destroy: async () => { destroyed = true; },
    }),
    update: async () => [0],
  };
  const database = {
    transaction: async (callback) => callback({ LOCK: { UPDATE: 'UPDATE' } }),
  };
  const response = makeResponse();

  try {
    await taskModule.createTask(
      {
        body: { scale: '2' },
        user: { id: 4 },
        file: {
          path: filePath,
          size: (await fs.stat(filePath)).size,
          mimetype: 'image/png',
          originalname: 'input.png',
        },
      },
      response,
      { add: async () => { throw new Error('queue unavailable'); } },
      {
        taskModel,
        userModel: { findByPk: async () => ({ id: 4 }) },
        database,
      },
    );

    assert.equal(response.statusCode, 500);
    assert.equal(destroyed, true);
    await assert.rejects(fs.access(filePath));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('cancellation commits the task state and signals an active queue job', async () => {
  const row = { id: 22, userId: 4, status: 'ACTIVE', jobId: 'job-22' };
  let cancellationRequested = false;
  const taskModel = {
    findOne: async ({ where }) => (where.id === row.id && where.userId === row.userId ? row : null),
    update: async (values) => {
      Object.assign(row, values);
      return [1];
    },
  };
  const queue = {
    getJob: async () => ({
      data: { taskId: row.id },
      getState: async () => 'active',
      updateData: async (data) => { cancellationRequested = data.cancelRequested; },
    }),
  };
  row.reload = async () => row;
  const response = makeResponse();

  await taskModule.cancelTask({ params: { id: row.id }, user: { id: 4 } }, response, queue, taskModel);

  assert.equal(response.statusCode, 200);
  assert.equal(row.status, 'CANCELED');
  assert.equal(cancellationRequested, true);
});

test('retry returns a service error and marks the task failed when queue insertion fails', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'website-task-retry-'));
  const filePath = path.join(directory, 'input.png');
  await sharp({ create: { width: 16, height: 16, channels: 3, background: '#336699' } }).png().toFile(filePath);
  const row = {
    id: 23,
    userId: 4,
    status: 'FAILED',
    filePath,
    fileName: 'input.png',
    parameters: { mimetype: 'image/png', format: 'png' },
    metadata: { processing: { scale: 2 } },
    scale: 2,
  };
  const updates = [];
  const taskModel = {
    findOne: async ({ where }) => (where.id === row.id && where.userId === row.userId ? row : null),
    update: async (values) => {
      updates.push(values);
      Object.assign(row, values);
      return [1];
    },
  };
  const response = makeResponse();

  try {
    await taskModule.retryTask(
      { params: { id: row.id }, user: { id: 4 } },
      response,
      { add: async () => { throw new Error('queue unavailable'); } },
      taskModel,
    );

    assert.equal(response.statusCode, 503);
    assert.deepEqual(updates.map(({ status }) => status), ['WAITING', 'FAILED']);
    assert.equal(row.status, 'FAILED');
    assert.match(response.body.message, /could not be queued/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('worker execution claims reject stale job IDs and fence prior executions', async () => {
  const row = {
    id: 9,
    jobId: 'current-job',
    status: 'WAITING',
    metadata: { processing: { attemptsStarted: 1 } },
    createdAt: new Date('2026-01-01T00:00:00Z'),
    update: async function update(values) {
      Object.assign(this, values);
    },
  };
  const database = {
    transaction: async (callback) => callback({ LOCK: { UPDATE: 'UPDATE' } }),
  };
  const taskModel = {
    findByPk: async () => row,
  };

  assert.equal(
    await executionModule.claimExecution({
      taskId: 9, jobId: 'old-job', workerId: 'worker-1', executionId: 'stale',
      database, taskModel,
    }),
    null,
  );
  const claimed = await executionModule.claimExecution({
    taskId: 9, jobId: 'current-job', workerId: 'worker-1', executionId: 'execution-2',
    database, taskModel,
  });

  assert.equal(row.status, 'ACTIVE');
  assert.equal(row.metadata.processing.executionId, 'execution-2');
  assert.equal(row.metadata.processing.attemptsStarted, 2);
  assert.equal(claimed.createdAt.toISOString(), '2026-01-01T00:00:00.000Z');
});

test('completed task download streams the owned result with its filename and image MIME type', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'website-task-download-'));
  const filePath = path.join(directory, 'generated.png');
  const fileBytes = Buffer.from('actual-result-image-bytes');
  await fs.writeFile(filePath, fileBytes);

  let lookup;
  const taskModel = {
    findOne: async (query) => {
      lookup = query;
      return {
        id: 37,
        status: 'COMPLETED',
        result: {
          outputPath: filePath,
          payload: { resultFile: 'ecovision-result.png' },
        },
      };
    },
  };
  const app = express();
  app.get('/api/tasks/:id/download', (req, res) => {
    req.user = { id: 4 };
    return taskModule.downloadTaskResult(req, res, { taskModel, resultsDir: directory });
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/tasks/37/download`, {
      headers: { Authorization: 'Bearer test-session' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.match(response.headers.get('content-disposition'), /ecovision-result\.png/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), fileBytes);
    assert.equal(lookup.where.id, 37);
    assert.equal(lookup.where.userId, 4);

    taskModel.findOne = async () => null;
    const notOwned = await fetch(`http://127.0.0.1:${port}/api/tasks/37/download`);
    assert.equal(notOwned.status, 404);

    taskModel.findOne = async () => ({
      id: 37,
      status: 'COMPLETED',
      result: { outputPath: path.join(directory, 'expired.png'), payload: {} },
    });
    const expiredResult = await fetch(`http://127.0.0.1:${port}/api/tasks/37/download`);
    assert.equal(expiredResult.status, 410);

    taskModel.findOne = async () => ({ id: 37, status: 'ACTIVE', result: null });
    const activeTask = await fetch(`http://127.0.0.1:${port}/api/tasks/37/download`);
    assert.equal(activeTask.status, 404);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('a later delivery fences an earlier execution before it can commit', async () => {
  const row = {
    id: 10,
    jobId: 'same-job',
    status: 'ACTIVE',
    metadata: { processing: { attemptsStarted: 1, executionId: 'first-execution' } },
    createdAt: new Date('2026-01-01T00:00:00Z'),
    update: async function update(values) {
      Object.assign(this, values);
    },
  };
  const database = {
    transaction: async (callback) => callback({ LOCK: { UPDATE: 'UPDATE' } }),
  };
  const taskModel = { findByPk: async () => row };

  const secondClaim = await executionModule.claimExecution({
    taskId: 10,
    jobId: 'same-job',
    workerId: 'worker-2',
    executionId: 'second-execution',
    database,
    taskModel,
  });

  assert.ok(secondClaim);
  assert.equal(row.metadata.processing.executionId, 'second-execution');
  assert.equal(row.metadata.processing.attemptsStarted, 2);
});
