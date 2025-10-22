import { Sequelize } from 'sequelize';
import dotenv from 'dotenv';

dotenv.config(); // Завантажує змінні середовища з .env

const dbUrl = process.env.DATABASE_URL;

if (!dbUrl) {
  console.error('🚨 FATAL ERROR: DATABASE_URL environment variable is not set.');
  process.exit(1);
}

// --- Ініціалізація Sequelize ---
export const sequelize = new Sequelize(dbUrl, {
  dialect: 'postgres',
  logging: false,
  dialectOptions: {
    ssl: process.env.DB_SSL === 'true' ? { require: true, rejectUnauthorized: false } : false,
  },
  pool: {
    max: 5,
    min: 0,
    acquire: 30000,
    idle: 10000,
  },
});

// --- Функція підключення з повторними спробами (Docker friendly) ---
export const connectDb = async (retries = 10, delay = 5000) => {
  while (retries) {
    try {
      await sequelize.authenticate();
      console.log('✅ PostgreSQL connection established successfully.');
      return;
    } catch (err) {
      console.error(`❌ Failed to connect to PostgreSQL (${err.message}). Retries left: ${retries - 1}`);
      retries -= 1;
      if (!retries) {
        console.error('💀 Exhausted all retries. Exiting.');
        process.exit(1);
      }
      await new Promise(res => setTimeout(res, delay)); // чекаємо перед наступною спробою
    }
  }
};
