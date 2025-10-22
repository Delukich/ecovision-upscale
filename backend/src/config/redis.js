import Redis from 'ioredis';
import dotenv from 'dotenv';

dotenv.config(); // Завантажуємо змінні середовища з .env

const redisUrl = process.env.REDIS_URL;

if (!redisUrl) {
  console.error('🚨 FATAL ERROR: REDIS_URL environment variable is not set.');
  process.exit(1);
}

// --- Створюємо підключення до Redis ---
export const redisConnection = new Redis(redisUrl, {
  maxRetriesPerRequest: null, // BullMQ рекомендує вимикати для стабільності
  enableReadyCheck: true, // Перевірка готовності Redis
});

redisConnection.on('connect', () => {
  console.log(`✅ Connected to Redis at ${redisUrl}`);
});

redisConnection.on('error', (err) => {
  console.error('❌ Redis connection error:', err.message);
});

redisConnection.on('close', () => {
  console.warn('⚠️ Redis connection closed. Retrying...');
});
