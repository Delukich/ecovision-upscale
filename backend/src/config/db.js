import { Sequelize } from 'sequelize';
import dotenv from 'dotenv';

dotenv.config(); // Load environment variables from the current working directory.

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  throw new Error('DATABASE_URL is required.');
}

// --- Initialize Sequelize ---
export const sequelize = new Sequelize(dbUrl, {
  dialect: 'postgres',
  logging: false,
  dialectOptions: {
    ssl: process.env.DB_SSL === 'true' ? { require: true } : false,
  },
  pool: {
    max: 5,
    min: 0,
    acquire: 30000,
    idle: 10000,
  },
});

// --- Retry database connections during container startup ---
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
      await new Promise((res) => setTimeout(res, delay)); // Wait before retrying.
    }
  }
};
