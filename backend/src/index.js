import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import http from 'http';
import fs from 'fs';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import { Server } from 'socket.io';
import BullMQ from 'bullmq';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter.js';
import { ExpressAdapter } from '@bull-board/express';
import { Op } from 'sequelize';
import { connectDb, sequelize } from './config/db.js';
import { redisConnection, waitForRedis } from './config/redis.js';
import { createTaskRoutes } from './routes/taskRoutes.js';
import { createAdminRoutes } from './routes/adminRoutes.js';
import authRoutes from './routes/authRoutes.js';
import { Task, Result, Session, User } from './models/index.js';
import { serializeTask } from './utils/taskSerializer.js';
import { hashSessionToken } from './utils/sessionToken.js';
import { computeQueuePosition } from './utils/queueHelpers.js';
import { fetchAverageProcessingMs, fetchWorkerSnapshots } from './utils/statistics.js';
import { authenticate, requireAdmin } from './middleware/authMiddleware.js';

const PORT = Number.parseInt(process.env.PORT || '8080', 10);
const QUEUE_NAME = process.env.QUEUE_NAME || 'analysis';
const UPLOAD_DIR = process.env.UPLOAD_DIR || '/app/uploads';
const RESULTS_DIR = process.env.RESULTS_DIR || `${UPLOAD_DIR}/results`;
const JWT_SECRET = process.env.JWT_SECRET;
const CORS_ORIGINS = (process.env.CORS_ORIGINS || 'http://localhost')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

if (!JWT_SECRET) {
  console.error('FATAL: JWT_SECRET missing before server bootstrap.');
  process.exit(1);
}
if (JWT_SECRET.length < 32) {
  console.error('FATAL: JWT_SECRET must contain at least 32 characters.');
  process.exit(1);
}

// Ensure the shared upload directory exists for API + worker containers.
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: CORS_ORIGINS,
    credentials: true,
  },
});

const { Queue, QueueEvents } = BullMQ;

const analysisQueue = new Queue(QUEUE_NAME, { connection: redisConnection });
const queueEvents = new QueueEvents(QUEUE_NAME, { connection: redisConnection });

const serverAdapter = new ExpressAdapter();
serverAdapter.setBasePath('/api/admin/queues');
createBullBoard({
  queues: [new BullMQAdapter(analysisQueue)],
  serverAdapter,
});

app.use(
  cors({
    origin: CORS_ORIGINS,
    credentials: true,
  }),
);
app.use(helmet());
app.use(express.json({ limit: '6mb' }));
app.use(express.urlencoded({ extended: true, limit: '6mb' }));
app.use('/api/admin/queues', authenticate, requireAdmin, serverAdapter.getRouter());

app.get('/healthz', async (_req, res) => {
  try {
    await Promise.all([sequelize.authenticate(), redisConnection.ping(), analysisQueue.waitUntilReady()]);
    return res.status(200).json({ status: 'ok' });
  } catch (error) {
    console.error('Readiness check failed:', error.message);
    return res.status(503).json({ status: 'unavailable' });
  }
});

const taskRoutesInstance = createTaskRoutes(analysisQueue);
app.use('/api/tasks', taskRoutesInstance);
app.use('/api/auth', authRoutes);
app.use('/api/admin', createAdminRoutes(analysisQueue));

app.get('/api/profile', authenticate, async (req, res, next) => {
  try {
    const user = await User.findByPk(req.user.id, {
      attributes: ['id', 'username', 'email', 'role', 'createdAt', 'lastLoginAt'],
    });
    return res.status(200).json(user);
  } catch (error) {
    if (
      error.name === 'JsonWebTokenError' ||
      error.name === 'TokenExpiredError' ||
      error.name === 'NotBeforeError'
    ) {
      return next(new Error('Authentication token expired or invalid.'));
    }
    return next(new Error('Authentication service temporarily unavailable.'));
  }
});

app.use((err, req, res, _next) => {
  const status = err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
    ? 413
    : err.status || (err instanceof multer.MulterError ? 400 : 500);
  const message = status >= 500 ? 'Internal server error.' : err.message || 'Invalid request.';
  if (status >= 500) {
    console.error('Unhandled request error:', err);
  }
  return res.status(status).json({ message });
});

const broadcastTask = async (taskId) => {
  const task = await Task.findOne({
    where: { id: taskId },
    include: [{ model: Result, as: 'result' }],
  });
  if (!task) return;
  io.to(`user:${task.userId}`).emit('task:update', serializeTask(task));
};

const emitQueueMetrics = async () => {
  const counts = await analysisQueue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed');
  const [averageProcessingMs, workerSnapshots] = await Promise.all([
    fetchAverageProcessingMs(),
    fetchWorkerSnapshots(),
  ]);
  io.emit('queue:metrics', {
    ...counts,
    averageProcessingMs,
    workerCount: workerSnapshots.filter((worker) => worker.status === 'online').length,
  });
};

const recoverWaitingTasks = async () => {
  try {
    const tasks = await Task.findAll({
      where: { status: 'WAITING', jobId: { [Op.not]: null } },
      order: [['id', 'ASC']],
      limit: 500,
    });

    for (const task of tasks) {
      try {
        const job = await analysisQueue.getJob(task.jobId);
        if (job) {
          if (await job.getState() === 'failed' && job.attemptsMade >= (job.opts?.attempts || 1)) {
            await Task.update(
              { status: 'FAILED', errorMessage: 'Image processing failed. Retry the task or contact an administrator.', currentStage: 'failed' },
              { where: { id: task.id, jobId: task.jobId, status: 'WAITING' } },
            );
          }
          continue;
        }

        const attemptsStarted = task.metadata?.processing?.attemptsStarted || 0;
        if (attemptsStarted >= 3) {
          await Task.update(
            { status: 'FAILED', errorMessage: 'Image processing could not be recovered. Retry the task or contact an administrator.', currentStage: 'failed' },
            { where: { id: task.id, jobId: task.jobId, status: 'WAITING' } },
          );
          continue;
        }
        await fs.promises.access(task.filePath);
        const metadata = task.parameters || {};
        await analysisQueue.add(
          'analyze-image',
          {
            taskId: task.id,
            userId: task.userId,
            filePath: task.filePath,
            fileName: task.fileName,
            mimetype: metadata.mimetype,
            format: metadata.format,
            width: metadata.width,
            height: metadata.height,
            totalPixels: metadata.totalPixels,
            estimatedDurationSec: task.estimatedDurationSec,
            scale: task.scale,
            simulatedDurationMs: (task.estimatedDurationSec || 180) * 1000,
            complexityScore: metadata.complexityScore,
            queuedAt: task.createdAt?.toISOString?.() || new Date().toISOString(),
          },
          {
            jobId: task.jobId,
            removeOnComplete: 100,
            removeOnFail: 1000,
            attempts: 3,
            backoff: { type: 'exponential', delay: 5000 },
          },
        );
        console.warn(`Recovered missing queue job for task ${task.id}.`);
      } catch (error) {
        if (error.code === 'ENOENT') {
          await Task.update(
            { status: 'FAILED', errorMessage: 'Original upload is no longer available.', currentStage: 'failed' },
            { where: { id: task.id, jobId: task.jobId, status: 'WAITING' } },
          );
        } else {
          console.error(`Could not recover queue job for task ${task.id}:`, error.message);
        }
      }
    }
  } catch (error) {
    console.error('Waiting-task recovery failed:', error.message);
  }
};

const waitForDatabaseSchema = async (retries = 60, delayMs = 1000) => {
  const expectedTables = Object.values(sequelize.models).map((model) => {
    const tableName = model.getTableName();
    return typeof tableName === 'string' ? tableName : tableName.tableName;
  });

  for (let attempt = 0; attempt < retries; attempt += 1) {
    const tables = await sequelize.getQueryInterface().showAllTables();
    const existing = new Set(tables.map((table) => (typeof table === 'string' ? table : table.tableName)));
    if (expectedTables.every((table) => existing.has(table))) return;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new Error('Database schema is not initialized. Start the primary API instance first.');
};

io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) {
    return next(new Error('Authentication token required.'));
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    const session = await Session.findOne({
      where: {
        [Op.or]: [{ token: hashSessionToken(token) }, { token }],
        userId: decoded.sub,
        revokedAt: { [Op.is]: null },
        expiresAt: { [Op.gt]: new Date() },
      },
    });
    if (!session) {
      return next(new Error('Session expired.'));
    }
    if (session.token === token) {
      await session.update({ token: hashSessionToken(token) });
    }
    socket.data.userId = decoded.sub;
    socket.join(`user:${decoded.sub}`);
    return next();
  } catch (error) {
    return next(error);
  }
});

io.on('connection', async (socket) => {
  console.log(`Socket connected ${socket.id} for user ${socket.data.userId}`);
  socket.emit('connected', { message: 'Socket connection established.' });
  await emitQueueMetrics().catch((error) => {
    console.error('Initial socket metrics failed:', error.message);
  });
  socket.on('disconnect', () => console.log(`Socket disconnected ${socket.id}`));
});

queueEvents.on('waiting', async ({ jobId }) => {
  try {
    const job = await analysisQueue.getJob(jobId);
    if (!job?.data?.taskId) return;
    const queuePosition = await computeQueuePosition(analysisQueue, job.id);
    const [updated] = await Task.update(
      { status: 'WAITING', queuePosition, currentStage: 'queued' },
      {
        where: {
          id: job.data.taskId,
          jobId: String(job.id),
          status: 'WAITING',
        },
      },
    );
    if (!updated) return;
    await broadcastTask(job.data.taskId);
    await emitQueueMetrics();
  } catch (error) {
    console.error('Queue waiting handler error:', error);
  }
});

queueEvents.on('active', async ({ jobId }) => {
  try {
    const job = await analysisQueue.getJob(jobId);
    if (!job?.data?.taskId) return;
    const [updated] = await Task.update(
      { status: 'ACTIVE', queuePosition: null, startedAt: new Date(), currentStage: 'processing' },
      {
        where: {
          id: job.data.taskId,
          jobId: String(job.id),
          status: { [Op.in]: ['WAITING', 'ACTIVE'] },
        },
      },
    );
    if (!updated) return;
    await broadcastTask(job.data.taskId);
    await emitQueueMetrics();
  } catch (error) {
    console.error('Queue active handler error:', error);
  }
});

queueEvents.on('progress', async ({ jobId, data }) => {
  try {
    const job = await analysisQueue.getJob(jobId);
    if (!job?.data?.taskId) return;
    const normalizedProgress =
      typeof data === 'number'
        ? data
        : typeof data === 'object' && data !== null && typeof data.progress === 'number'
          ? data.progress
          : Number.parseInt(`${data}`, 10) || 0;
    const executionId =
      typeof data === 'object' && data !== null && typeof data.executionId === 'string'
        ? data.executionId
        : null;
    if (!executionId) return;
    const stage =
      typeof data === 'object' && data !== null && typeof data.stage === 'string'
        ? data.stage
        : null;
    const [updated] = await Task.update(
      { progress: normalizedProgress, status: 'ACTIVE', ...(stage ? { currentStage: stage } : {}) },
      {
        where: {
          [Op.and]: [
            {
              id: job.data.taskId,
              jobId: String(job.id),
              status: { [Op.in]: ['WAITING', 'ACTIVE'] },
            },
            sequelize.where(sequelize.json('metadata.processing.executionId'), executionId),
          ],
        },
      },
    );
    if (!updated) return;
    await broadcastTask(job.data.taskId);
  } catch (error) {
    console.error('Queue progress handler error:', error);
  }
});

queueEvents.on('completed', async ({ jobId }) => {
  try {
    const job = await analysisQueue.getJob(jobId);
    if (!job?.data?.taskId) return;
    await broadcastTask(job.data.taskId);
    await emitQueueMetrics();
  } catch (error) {
    console.error('Queue completed handler error:', error);
  }
});

queueEvents.on('failed', async ({ jobId, failedReason }) => {
  try {
    const job = await analysisQueue.getJob(jobId);
    if (!job?.data?.taskId) return;
    if ((job.opts?.attempts || 1) > job.attemptsMade) {
      const [retrying] = await Task.update(
        { status: 'WAITING', progress: 0, queuePosition: null, currentStage: 'retrying' },
        {
          where: {
            id: job.data.taskId,
            jobId: String(job.id),
            status: { [Op.in]: ['WAITING', 'ACTIVE'] },
          },
        },
      );
      if (retrying) await broadcastTask(job.data.taskId);
      await emitQueueMetrics();
      return;
    }
    const [updated] = await Task.update(
      {
        status: 'FAILED',
        errorMessage: 'Image processing failed. Retry the task or contact an administrator.',
        queuePosition: null,
        currentStage: 'failed',
      },
      {
        where: {
          id: job.data.taskId,
          jobId: String(job.id),
          status: { [Op.in]: ['WAITING', 'ACTIVE'] },
        },
      },
    );
    if (!updated) {
      await emitQueueMetrics();
      return;
    }
    console.error(`Queue job ${job.id} failed after retries:`, failedReason);
    await broadcastTask(job.data.taskId);
    await emitQueueMetrics();
  } catch (error) {
    console.error('Queue failed handler error:', error);
  }
});

queueEvents.on('error', (error) => {
  console.error('Queue events error:', error);
});

const startServer = async () => {
  try {
    await connectDb();
    await waitForRedis();
    await queueEvents.waitUntilReady();
    const instanceName = process.env.INSTANCE_NAME;
    if (!instanceName || instanceName === 'api1') {
      await sequelize.sync();
      console.log('Missing database tables initialized by', instanceName || 'local instance');
    } else {
      await waitForDatabaseSchema();
      console.log('Database sync skipped for', instanceName);
    }
    await analysisQueue.waitUntilReady();
    await recoverWaitingTasks();
    recoveryTimer = setInterval(recoverWaitingTasks, 30000);
    console.log('Database and queue ready.');
    server.listen(PORT, () => {
      console.log(`API server listening on http://0.0.0.0:${PORT}`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();

let shuttingDown = false;
let recoveryTimer;
const shutdown = async (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; shutting down API.`);
  clearInterval(recoveryTimer);
  await new Promise((resolve) => io.close(resolve));
  await queueEvents.close();
  await analysisQueue.close();
  await redisConnection.quit();
  await sequelize.close();
};

const handleShutdownSignal = (signal) => {
  shutdown(signal).catch((error) => {
    console.error('API shutdown failed:', error);
    process.exitCode = 1;
  });
};

process.once('SIGTERM', () => handleShutdownSignal('SIGTERM'));
process.once('SIGINT', () => handleShutdownSignal('SIGINT'));
