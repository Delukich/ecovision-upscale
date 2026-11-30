import fs from 'fs';
import { randomUUID } from 'crypto';
import { Router } from 'express';
import multer from 'multer';
import {
  cancelTask,
  createTask,
  downloadTaskResult,
  getTaskResultJson,
  getQueueMetrics,
  getTaskById,
  getTasks,
  retryTask,
} from '../controllers/taskController.js';
import { authenticate, requireAdmin } from '../middleware/authMiddleware.js';

const UPLOAD_DIR = process.env.UPLOAD_DIR || '/app/uploads';
const MAX_FILE_SIZE_BYTES = Number.parseInt(process.env.MAX_UPLOAD_BYTES || `${5 * 1024 * 1024}`, 10);

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      cb(null, UPLOAD_DIR);
    } catch (error) {
      cb(error);
    }
  },
  filename: (req, file, cb) => {
    const safeBase = (file.originalname || 'upload')
      .replace(/[^a-zA-Z0-9.\-_]/g, '_')
      .slice(-120);
    cb(null, `${randomUUID()}-${safeBase}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
});

export const createTaskRoutes = (analysisQueue) => {
  const router = Router();

  router.use(authenticate);

  router.get('/', async (req, res, next) => {
    try {
      await getTasks(req, res);
    } catch (error) {
      next(error);
    }
  });

  router.get('/metrics', requireAdmin, async (req, res, next) => {
    try {
      await getQueueMetrics(req, res, analysisQueue);
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      await getTaskById(req, res);
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id/download', async (req, res, next) => {
    try {
      await downloadTaskResult(req, res);
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id/result-json', async (req, res, next) => {
    try {
      await getTaskResultJson(req, res);
    } catch (error) {
      next(error);
    }
  });

  router.post('/', upload.single('image'), async (req, res, next) => {
    try {
      await createTask(req, res, analysisQueue);
    } catch (error) {
      next(error);
    }
  });

  router.post('/:id/retry', async (req, res, next) => {
    try {
      await retryTask(req, res, analysisQueue);
    } catch (error) {
      next(error);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      await cancelTask(req, res, analysisQueue);
    } catch (error) {
      next(error);
    }
  });

  return router;
};
