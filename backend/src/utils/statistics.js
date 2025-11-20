import { Op } from 'sequelize';
import { Task } from '../models/Task.js';
import { redisConnection } from '../config/redis.js';

const ACTIVE_HEARTBEAT_WINDOW_MS = 30 * 1000;

const scanKeys = async (pattern, count = 100) => {
  let cursor = '0';
  const keys = [];
  do {
    const [nextCursor, batch] = await redisConnection.scan(cursor, 'MATCH', pattern, 'COUNT', count);
    cursor = nextCursor;
    if (Array.isArray(batch) && batch.length) {
      keys.push(...batch);
    }
  } while (cursor !== '0');
  return keys;
};

export const fetchAverageProcessingMs = async (limit = 50) => {
  const tasks = await Task.findAll({
    where: {
      status: 'COMPLETED',
      processingTimeMs: { [Op.ne]: null },
    },
    limit,
    order: [['completedAt', 'DESC']],
    attributes: ['processingTimeMs'],
  });
  if (!tasks.length) return 0;
  const total = tasks.reduce((sum, task) => sum + (task.processingTimeMs || 0), 0);
  return Math.round(total / tasks.length);
};

export const fetchWorkerSnapshots = async () => {
  const now = Date.now();
  const keys = await scanKeys('worker:heartbeat:*');
  if (!keys.length) return [];
  const values = await Promise.all(keys.map((key) => redisConnection.get(key)));
  return values
    .map((raw) => {
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .map((entry) => {
      const lastSeenAt = new Date(entry.lastSeenAt);
      const isOnline = now - lastSeenAt.getTime() <= ACTIVE_HEARTBEAT_WINDOW_MS;
      return {
        id: entry.id,
        lastSeenAt: entry.lastSeenAt,
        status: isOnline ? 'online' : 'offline',
      };
    });
};
