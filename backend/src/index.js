import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import http from 'http';
import { Server } from 'socket.io';
import { Queue, QueueEvents } from 'bullmq';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter.js';
import { ExpressAdapter } from '@bull-board/express';
import path from 'path';
import { fileURLToPath } from 'url';

// Конфігурація та моделі
import { connectDb, sequelize } from './config/db.js';
import { redisConnection } from './config/redis.js';
import { Task } from './models/Task.js';
import { User } from './models/User.js';

// Маршрути
import { createTaskRoutes } from './routes/taskRoutes.js';
import authRoutes from './routes/authRoutes.js';

// --- Допоміжна функція для __dirname в ES Modules ---
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- Ініціалізація ---
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }, // ⚠️ Для продакшену обмеж це!
});

const PORT = process.env.PORT || 8080;
const QUEUE_NAME = 'analysis';

// --- 1. Налаштування BullMQ ---
const analysisQueue = new Queue(QUEUE_NAME, { connection: redisConnection });
const queueEvents = new QueueEvents(QUEUE_NAME, { connection: redisConnection });

// --- 2. Bull Board (адмін-панель) ---
const serverAdapter = new ExpressAdapter();
serverAdapter.setBasePath('/admin/queues');
createBullBoard({
  queues: [new BullMQAdapter(analysisQueue)],
  serverAdapter,
});

// --- 3. Middleware ---
app.use(cors());
app.use(helmet());
app.use(express.json());
app.use(express.static('public'));
app.use('/admin/queues', serverAdapter.getRouter());

// --- 4. Маршрути ---
const taskRoutesInstance = createTaskRoutes(analysisQueue);
app.use('/api/tasks', taskRoutesInstance);
app.use('/api/auth', authRoutes);

// --- 5. WebSocket ---
io.on('connection', (socket) => {
  console.log(`🔌 Client Connected: ${socket.id}`);
  socket.on('disconnect', () => console.log(`🔌 Client Disconnected: ${socket.id}`));
});

// --- 6. Події черги ---
queueEvents.on('progress', async ({ jobId, data }) => {
  console.log(`⏳ Job ${jobId} progress: ${data}%`);
  const job = await analysisQueue.getJob(jobId);
  if (job?.data?.taskId) io.emit('task_progress', { taskId: job.data.taskId, progress: data });
});

queueEvents.on('completed', async ({ jobId, returnvalue }) => {
  console.log(`✅ Job ${jobId} completed`);
  const job = await analysisQueue.getJob(jobId);
  if (job?.data?.taskId) io.emit('task_completed', { taskId: job.data.taskId, result: returnvalue });
});

queueEvents.on('failed', async ({ jobId, failedReason }) => {
  console.error(`❌ Job ${jobId} failed: ${failedReason}`);
  const job = await analysisQueue.getJob(jobId);
  if (job?.data?.taskId) io.emit('task_failed', { taskId: job.data.taskId, error: failedReason });
});

// --- 7. Запуск сервера ---
const startServer = async () => {
  try {
    await connectDb();
    await sequelize.sync();
    console.log('✅ Database synced successfully.');

    server.listen(PORT, () => {
      console.log(`🚀 API Server running on http://localhost:${PORT}`);
      console.log(`📊 Bull Board running on http://localhost/admin/queues (via Nginx)`);
    });
  } catch (error) {
    console.error('🚨 Failed to start server:', error);
    process.exit(1);
  }
};

startServer();
