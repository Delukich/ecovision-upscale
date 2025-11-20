import Redis from 'ioredis';
import dotenv from 'dotenv';

dotenv.config();

const DEFAULT_REDIS_URL = 'redis://redis:6379';
const redisUrl = process.env.REDIS_URL || DEFAULT_REDIS_URL;

if (!process.env.REDIS_URL) {
  console.warn(`REDIS_URL is not set; falling back to Docker service URL (${DEFAULT_REDIS_URL}).`);
}

if (!redisUrl) {
  console.error('FATAL ERROR: REDIS_URL could not be resolved.');
  process.exit(1);
}

export const redisConnection = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
});

redisConnection.on('connect', () => {
  console.log(`Redis: Connected to ${redisUrl}`);
});

redisConnection.on('error', (err) => {
  console.error('Redis connection error:', err.message);
});

redisConnection.on('close', () => {
  console.warn('Redis connection closed. Retrying...');
});

export const waitForRedis = async (retries = 10, delay = 3000) => {
  let attempts = retries;
  while (attempts > 0) {
    try {
      if (redisConnection.status === 'ready') {
        return;
      }
      await redisConnection.ping();
      return;
    } catch (error) {
      attempts -= 1;
      console.error(`Failed to connect to Redis (${error.message}). Retries left: ${attempts}`);
      if (attempts === 0) {
        console.error('Exhausted Redis connection retries. Exiting.');
        process.exit(1);
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
};
