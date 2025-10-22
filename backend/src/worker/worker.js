import { Worker } from 'bullmq';
import { redisConnection } from '../config/redis.js'; // Correct import from config
import { Task } from '../models/Task.js';
import { analyzeImage } from '../services/imageAnalysis.js';
import { connectDb, sequelize } from '../config/db.js'; // Import connectDb and sequelize
import fs from 'fs/promises'; // Import fs promises for potential file operations

const QUEUE_NAME = 'analysis';

const startWorker = async () => {
  try {
    // Connect to DB *before* starting the worker
    await connectDb();
    // Optional: Sync DB if needed, though usually API does this. Be careful with sync options.
    // await sequelize.sync();
    console.log('Worker connected to DB.');

    console.log('Worker is starting...');

    const worker = new Worker(QUEUE_NAME, async (job) => {
      const { taskId, filePath } = job.data;
      console.log(`Processing job ${job.id} (Task ID: ${taskId}) for file: ${filePath}`);

      // Check if file exists before processing
      try {
        await fs.access(filePath);
      } catch (fileError) {
        console.error(`File not accessible at path: ${filePath}`, fileError);
        await Task.update({
          status: 'FAILED',
          errorMessage: `Worker error: Input file not found at ${filePath}`,
        }, { where: { id: taskId } });
        throw new Error(`Input file not found: ${filePath}`); // Fail the job
      }

      try {
        await Task.update({ status: 'RUNNING', progress: 0 }, { where: { id: taskId } });

        const result = await analyzeImage(filePath, async (progress) => {
          // Check if job is still active before updating progress
          const currentJob = await analysisQueue.getJob(job.id); // Assuming analysisQueue is accessible or re-created
          if (currentJob && !await currentJob.isCompleted() && !await currentJob.isFailed()) {
             await job.updateProgress(progress);
             await Task.update({ progress }, { where: { id: taskId } });
             console.log(`Task ${taskId} progress: ${progress}%`);
          } else {
             console.log(`Job ${job.id} (Task ${taskId}) is no longer active, skipping progress update.`);
             // Optionally throw an error to stop processing if the job was cancelled
          }
        });


        await Task.update({
          status: 'COMPLETED',
          progress: 100,
          result: result,
        }, { where: { id: taskId } });

        console.log(`✅ Analysis complete for task ${taskId}`);
        return result; // Return result for BullMQ

      } catch (error) {
        console.error(`❌ Job ${job.id} failed during processing task ${taskId} (File: ${filePath})`, error);
        await Task.update({
          status: 'FAILED',
          errorMessage: error.message || 'Unknown processing error',
        }, { where: { id: taskId } });
        // Re-throw the error so BullMQ marks the job as failed
        throw error;
      }
    }, {
      connection: redisConnection,
      concurrency: 2, // Process up to 2 jobs concurrently
      removeOnComplete: { count: 1000 }, // Keep last 1000 completed jobs
      removeOnFail: { count: 5000 }      // Keep last 5000 failed jobs
    });

    worker.on('completed', (job, result) => {
      console.log(`🎉 Job ${job.id} (Task ${job.data.taskId}) completed successfully.`);
    });

    worker.on('failed', (job, err) => {
      // Logging is already done inside the job handler, this is extra confirmation
      console.error(`🚨 Job ${job?.id} (Task ${job?.data?.taskId}) failed globally: ${err.message}`);
    });

     worker.on('error', err => {
        // Log generic worker errors (e.g., connection issues)
        console.error('🚦 Worker encountered an error:', err);
     });

    console.log(`👷 Worker started successfully and is waiting for jobs on queue "${QUEUE_NAME}".`);

  } catch(error) {
      console.error("🚨 Failed to start worker:", error);
      process.exit(1); // Exit if worker cannot start (e.g., DB connection fails)
  }
};

startWorker(); // Run the async function to start the worker