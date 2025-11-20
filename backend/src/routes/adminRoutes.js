import { Router } from 'express';
import { authenticate, requireAdmin } from '../middleware/authMiddleware.js';
import { fetchAverageProcessingMs, fetchWorkerSnapshots } from '../utils/statistics.js';
import { Task } from '../models/index.js';

export const createAdminRoutes = (analysisQueue) => {
  const router = Router();

  router.use(authenticate, requireAdmin);

  router.get('/overview', async (_req, res) => {
    try {
      const counts = await analysisQueue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed');
      const [averageProcessingMs, workers, scaleGroups] = await Promise.all([
        fetchAverageProcessingMs(),
        fetchWorkerSnapshots(),
        Task.count({ group: ['scale'] }),
      ]);

      const scaleDistribution = Array.isArray(scaleGroups)
        ? scaleGroups.reduce(
            (acc, entry) => ({
              ...acc,
              [`x${entry.scale}`]: Number(entry.count || entry.dataValues?.count || 0),
            }),
            {},
          )
        : {};

      return res.status(200).json({
        counts,
        averageProcessingMs,
        workerCount: workers.filter((worker) => worker.status === 'online').length,
        workers,
        bullBoardUrl: '/admin/queues',
        scaleDistribution,
      });
    } catch (error) {
      console.error('Failed to build admin overview:', error);
      return res.status(500).json({ message: 'Unable to load admin overview.' });
    }
  });

  return router;
};
