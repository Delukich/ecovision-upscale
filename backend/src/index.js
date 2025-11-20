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
import { computeQueuePosition } from './utils/queueHelpers.js';
import { fetchAverageProcessingMs, fetchWorkerSnapshots } from './utils/statistics.js';
import { authenticate, requireAdmin } from './middleware/authMiddleware.js';

const PORT = Number.parseInt(process.env.PORT || '8080', 10);
const QUEUE_NAME = process.env.QUEUE_NAME || 'analysis';
const UPLOAD_DIR = process.env.UPLOAD_DIR || '/app/uploads';
const RESULTS_DIR = process.env.RESULTS_DIR || `${UPLOAD_DIR}/results`;
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  console.error('FATAL: JWT_SECRET missing before server bootstrap.');
  process.exit(1);
}

// Ensure the shared upload directory exists for API + worker containers.
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.CORS_ORIGINS ? process.env.CORS_ORIGINS.split(',') : true,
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
    origin: process.env.CORS_ORIGINS ? process.env.CORS_ORIGINS.split(',') : true,
    credentials: true,
  }),
);
app.use(helmet());
app.use(express.json({ limit: '6mb' }));
app.use(express.urlencoded({ extended: true, limit: '6mb' }));
app.use('/api/admin/queues', authenticate, requireAdmin, serverAdapter.getRouter());

app.get('/healthz', (_req, res) => res.status(200).json({ status: 'ok' }));

const taskRoutesInstance = createTaskRoutes(analysisQueue);
app.use('/api/tasks', taskRoutesInstance);
app.use('/api/auth', authRoutes);
app.use('/api/admin', createAdminRoutes(analysisQueue));

app.get('/api/profile', authenticate, async (req, res) => {
  const user = await User.findByPk(req.user.id, {
    attributes: ['id', 'username', 'email', 'role', 'createdAt', 'lastLoginAt'],
  });
  return res.status(200).json(user);
});

app.use((err, req, res, _next) => {
  const status = err.status || (err instanceof multer.MulterError ? 400 : 500);
  const message = err.message || 'Internal server error.';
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

io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) {
    return next(new Error('Authentication token required.'));
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const session = await Session.findOne({
      where: {
        token,
        userId: decoded.sub,
        revokedAt: { [Op.is]: null },
        expiresAt: { [Op.gt]: new Date() },
      },
    });
    if (!session) {
      return next(new Error('Session expired.'));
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
  await emitQueueMetrics();
  socket.on('disconnect', () => console.log(`Socket disconnected ${socket.id}`));
});

queueEvents.on('waiting', async ({ jobId }) => {
  try {
    const job = await analysisQueue.getJob(jobId);
    if (!job?.data?.taskId) return;
    const queuePosition = await computeQueuePosition(analysisQueue, job.id);
    await Task.update(
      { status: 'WAITING', queuePosition, currentStage: 'queued' },
      {
        where: {
          id: job.data.taskId,
          status: {
            [Op.notIn]: ['CANCELED', 'CANCELLED'],
          },
        },
      },
    );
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
    await Task.update(
      { status: 'ACTIVE', queuePosition: null, startedAt: new Date(), currentStage: 'processing' },
      {
        where: {
          id: job.data.taskId,
          status: {
            [Op.notIn]: ['CANCELED', 'CANCELLED'],
          },
        },
      },
    );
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
    const stage =
      typeof data === 'object' && data !== null && typeof data.stage === 'string'
        ? data.stage
        : null;
    await Task.update(
      { progress: normalizedProgress, status: 'ACTIVE', ...(stage ? { currentStage: stage } : {}) },
      {
        where: {
          id: job.data.taskId,
          status: {
            [Op.notIn]: ['CANCELED', 'CANCELLED'],
          },
        },
      },
    );
    await broadcastTask(job.data.taskId);
  } catch (error) {
    console.error('Queue progress handler error:', error);
  }
});

queueEvents.on('completed', async ({ jobId }) => {
  try {
    const job = await analysisQueue.getJob(jobId);
    if (!job?.data?.taskId) return;
    const task = await Task.findByPk(job.data.taskId);
    if (!task) return;
    if (task.status === 'CANCELED') {
      await emitQueueMetrics();
      return;
    }
    await Task.update(
      { status: 'COMPLETED', progress: 100, queuePosition: null, currentStage: 'completed' },
      { where: { id: job.data.taskId } },
    );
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
    const task = await Task.findByPk(job.data.taskId);
    if (!task) return;
    if (task.status === 'CANCELED') {
      await emitQueueMetrics();
      return;
    }
    await Task.update(
      { status: 'FAILED', errorMessage: failedReason, queuePosition: null, currentStage: 'failed' },
      { where: { id: job.data.taskId } },
    );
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
      await sequelize.sync({ alter: true });
      console.log('Database synchronized by', instanceName || 'local instance');
    } else {
      console.log('Database sync skipped for', instanceName);
    }
    await analysisQueue.waitUntilReady();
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
