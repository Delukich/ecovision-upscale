import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import BullMQ from 'bullmq';
import { Op } from 'sequelize';
import { redisConnection, waitForRedis } from '../config/redis.js';
import { connectDb, sequelize } from '../config/db.js';
import { Task } from '../models/Task.js';
import { Result } from '../models/Result.js';
import { analyzeImage } from '../services/imageAnalysis.js';
import { claimExecution, StaleTaskError, TaskCancellationError } from './taskExecution.js';

const { Worker } = BullMQ;

const QUEUE_NAME = process.env.QUEUE_NAME || 'analysis';
const UPLOAD_DIR = process.env.UPLOAD_DIR || '/app/uploads';
const RESULTS_DIR = process.env.RESULTS_DIR || `${UPLOAD_DIR}/results`;
const HEARTBEAT_TTL_SECONDS = Number.parseInt(process.env.WORKER_HEARTBEAT_TTL || '30', 10);
const WORKER_BASE_NAME = process.env.WORKER_BASE_NAME || 'worker';
const WORKER_INSTANCE_COUNT = Number.parseInt(process.env.WORKER_INSTANCE_COUNT || '2', 10);
const HOSTNAME = process.env.HOSTNAME || `host-${process.pid}`;
const MIN_SIMULATED_MS = Number.parseInt(process.env.MIN_SIMULATED_MS || `${3 * 60 * 1000}`, 10);
const MAX_SIMULATED_MS = Number.parseInt(process.env.MAX_SIMULATED_MS || `${6 * 60 * 1000}`, 10);

const activeWorkers = [];
const heartbeatTimers = new Map();

const resolveWorkerIds = () => {
  if (process.env.WORKER_ID) {
    return [process.env.WORKER_ID];
  }
  if (process.env.WORKER_IDS) {
    return process.env.WORKER_IDS
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
  }
  return Array.from({ length: WORKER_INSTANCE_COUNT }, (_, index) => `${WORKER_BASE_NAME}${index + 1}@${HOSTNAME}`);
};

const ensureTaskNotCancelled = async (taskId, job, executionId) => {
  const task = await Task.findByPk(taskId);
  if (!task) {
    throw new StaleTaskError();
  }
  if (task.jobId && String(task.jobId) !== String(job?.id)) {
    throw new StaleTaskError();
  }
  if (task.status === 'CANCELED' || task.status === 'CANCELLED') {
    throw new TaskCancellationError();
  }
  if (!['WAITING', 'ACTIVE'].includes(task.status)) {
    throw new StaleTaskError();
  }
  if (executionId && task.metadata?.processing?.executionId !== executionId) {
    throw new StaleTaskError();
  }
  if (job?.data?.cancelRequested) {
    throw new TaskCancellationError();
  }
  return task;
};

const startHeartbeat = (workerId) => {
  const sendHeartbeat = async () => {
    try {
      await redisConnection.set(
        `worker:heartbeat:${workerId}`,
        JSON.stringify({ id: workerId, lastSeenAt: new Date().toISOString() }),
        'EX',
        HEARTBEAT_TTL_SECONDS,
      );
    } catch (error) {
      console.error('Failed to send worker heartbeat:', error.message);
    }
  };
  sendHeartbeat();
  return setInterval(sendHeartbeat, Math.max(HEARTBEAT_TTL_SECONDS - 5, 5) * 1000);
};

const waitWithCancellation = async (taskId, durationMs, checkIntervalMs = 5000, job, executionId) => {
  let remaining = durationMs;
  while (remaining > 0) {
    const slice = Math.min(checkIntervalMs, remaining);
    await sleep(slice);
    remaining -= slice;
    await ensureTaskNotCancelled(taskId, job, executionId);
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const reportProgress = async (job, taskId, progress, stage, executionId) => {
  await ensureTaskNotCancelled(taskId, job, executionId);
  await job.updateProgress({ progress, stage, executionId });
};

const handleCancellation = async (job, taskId, workerLabel) => {
  await Task.update(
    {
      status: 'CANCELED',
      progress: 0,
      errorMessage: 'Cancelled by user.',
      currentStage: 'cancelled',
      queuePosition: null,
    },
    {
      where: {
        id: taskId,
        jobId: String(job.id),
        status: { [Op.in]: ['WAITING', 'ACTIVE'] },
      },
    },
  );
  try {
    await job.updateProgress({ progress: 0, stage: 'cancelled' });
  } catch (progressError) {
    console.warn(`Failed to push cancellation progress for task ${taskId}:`, progressError.message);
  }
  const workerName = workerLabel || 'worker';
  console.warn(`Worker ${workerName} acknowledged cancellation for task ${taskId}.`);
};

const clampSimulatedDuration = (value) => {
  if (!Number.isFinite(value) || value <= 0) {
    return MIN_SIMULATED_MS;
  }
  return Math.max(MIN_SIMULATED_MS, Math.min(MAX_SIMULATED_MS, Math.round(value)));
};

const resolveSimulatedDurationMs = (job) => {
  if (job?.data?.simulatedDurationMs) {
    return clampSimulatedDuration(job.data.simulatedDurationMs);
  }
  if (job?.data?.estimatedDurationSec) {
    return clampSimulatedDuration(job.data.estimatedDurationSec * 1000);
  }
  const randomTarget = MIN_SIMULATED_MS + Math.random() * (MAX_SIMULATED_MS - MIN_SIMULATED_MS);
  return clampSimulatedDuration(randomTarget);
};

const runSimulatedProgress = async ({ job, taskId, durationMs, startingProgress = 60, executionId }) => {
  if (durationMs <= 0) {
    return;
  }
  const steps = Math.max(6, Math.round(durationMs / 15000));
  const increment = durationMs / steps;
  const progressSpan = 100 - startingProgress;
  for (let i = 1; i <= steps; i += 1) {
    await waitWithCancellation(taskId, increment, Math.min(5000, increment), job, executionId);
    const percent = Math.min(100, Math.round(startingProgress + (progressSpan * i) / steps));
    let stage = 'refining';
    if (percent >= 95) {
      stage = 'finalizing';
    } else if (percent >= 80) {
      stage = 'cooldown';
    }
    await reportProgress(job, taskId, percent, stage, executionId);
  }
};

const writeResultJson = async ({ taskId, summary, payload }) => {
  const jsonPath = path.join(RESULTS_DIR, `result_${taskId}.json`);
  const body = JSON.stringify({ summary, payload }, null, 2);
  await fs.writeFile(jsonPath, body);
  return jsonPath;
};

const buildProcessor = (workerId) => async (job) => {
  const { taskId, filePath, fileName, mimetype, scale = 2 } = job.data;
  const resolvedPath = path.isAbsolute(filePath) ? filePath : path.resolve(process.cwd(), filePath);
  const executionId = randomUUID();
  console.log(`Worker ${workerId} received job ${job.id} for task ${taskId}`);

  let artifactPath;
  try {
    const timing = await claimExecution({ taskId, jobId: job.id, workerId, executionId });
    if (!timing) throw new StaleTaskError();

    await fs.access(resolvedPath);
    await reportProgress(job, taskId, 0, 'starting', executionId);
    await reportProgress(job, taskId, 10, 'metadata', executionId);
    await reportProgress(job, taskId, 20, 'analysis', executionId);
    await reportProgress(job, taskId, 30, 'upscaling', executionId);

    const result = await analyzeImage({
      taskId,
      filePath: resolvedPath,
      originalFileName: fileName,
      mimetype,
      scale,
      outputFileName: `result_${taskId}_${executionId}.png`,
    });
    artifactPath = result.outputPath;

    await reportProgress(job, taskId, 40, 'enhancing', executionId);
    await reportProgress(job, taskId, 55, 'stabilizing', executionId);

    const startedAt = new Date(timing.startedAt);
    const createdAt = timing.createdAt ? new Date(timing.createdAt) : startedAt;
    const targetDurationMs = resolveSimulatedDurationMs(job);
    const remainingMs = Math.max(0, targetDurationMs - (Date.now() - startedAt.getTime()));
    await runSimulatedProgress({
      job,
      taskId,
      durationMs: remainingMs,
      startingProgress: 60,
      executionId,
    });
    await ensureTaskNotCancelled(taskId, job, executionId);

    const completedAt = new Date();
    const processingTimeMs = completedAt.getTime() - startedAt.getTime();
    const queueDurationMs = Math.max(0, startedAt.getTime() - createdAt.getTime());
    const processingDurationSeconds = Math.max(1, Math.round(processingTimeMs / 1000));
    const queueWaitTimeSeconds = Math.max(0, Math.round(queueDurationMs / 1000));
    const summary = 'Upscale completed successfully';
    const payload = {
      sourceFile: fileName,
      mimetype,
      upscaleFactor: result.scale,
      originalResolution: `${result.original.width}x${result.original.height}`,
      finalResolution: `${result.upscaled.width}x${result.upscaled.height}`,
      processingDurationSeconds,
      queueWaitTimeSeconds,
      timestamp: completedAt.toISOString(),
      resultFile: result.resultFileName || path.basename(result.outputPath),
    };

    let previousArtifactPath = null;
    const committed = await sequelize.transaction(async (transaction) => {
      const task = await Task.findByPk(taskId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (
        !task ||
        String(task.jobId) !== String(job.id) ||
        task.status !== 'ACTIVE' ||
        task.metadata?.processing?.executionId !== executionId
      ) {
        return false;
      }

      const nextMetadata = {
        ...(task.metadata || {}),
        processing: {
          ...(task.metadata?.processing || {}),
          stage: 'completed',
          scale: result.scale,
          originalResolution: payload.originalResolution,
          finalResolution: payload.finalResolution,
          complexityScore: task.metadata?.processing?.complexityScore,
        },
        timing: {
          ...(task.metadata?.timing || {}),
          processingDurationSeconds,
          queueWaitTimeSeconds,
          completedAt: payload.timestamp,
          simulatedDurationMs: targetDurationMs,
        },
      };
      const previousResult = await Result.findOne({
        where: { taskId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      previousArtifactPath = previousResult?.outputPath || null;
      await Result.upsert({
        taskId,
        summary,
        payload,
        outputPath: result.outputPath,
        artifactMimeType: 'image/png',
        previewImagePath: null,
        generatedAt: completedAt,
      }, { transaction });
      await task.update(
        {
          status: 'COMPLETED',
          progress: 100,
          errorMessage: null,
          completedAt,
          processingTimeMs,
          currentStage: 'completed',
          metadata: nextMetadata,
        },
        { transaction },
      );
      return true;
    });

    if (!committed) throw new StaleTaskError();
    if (
      previousArtifactPath &&
      previousArtifactPath !== result.outputPath &&
      path.resolve(previousArtifactPath).startsWith(`${path.resolve(RESULTS_DIR)}${path.sep}`)
    ) {
      await fs.unlink(previousArtifactPath).catch((error) => {
        if (error.code !== 'ENOENT') {
          console.warn(`Could not remove replaced result for task ${taskId}:`, error.message);
        }
      });
    }
    await writeResultJson({ taskId, summary, payload }).catch((error) => {
      console.warn(`Could not persist result metadata for task ${taskId}:`, error.message);
    });
    console.log(`Worker ${workerId} completed task ${taskId}.`);
    return { ...result, completedAt, processingTimeMs, queueDurationMs };
  } catch (error) {
    if (artifactPath) {
      try {
        await fs.unlink(artifactPath);
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') {
          console.warn(`Unable to remove artifact for task ${taskId}:`, cleanupError.message);
        }
      }
    }
    if (error instanceof StaleTaskError) {
      console.warn(`Worker ${workerId} stopped stale execution for task ${taskId}.`);
      return null;
    }
    if (error instanceof TaskCancellationError) {
      await handleCancellation(job, taskId, workerId);
      return null;
    }
    console.error(`Worker ${workerId} failed to upscale task ${taskId}:`, error);
    throw error;
  }
};

const startWorker = async () => {
  try {
    await connectDb();
    await waitForRedis();
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    await fs.mkdir(RESULTS_DIR, { recursive: true });
    console.log('Worker connected to database, bootstrapping queue processor.');
    const workerIds = resolveWorkerIds();
    workerIds.forEach((workerId) => {
      const heartbeatTimer = startHeartbeat(workerId);
      heartbeatTimers.set(workerId, heartbeatTimer);
      const worker = new Worker(
        QUEUE_NAME,
        buildProcessor(workerId),
        {
          connection: redisConnection,
          concurrency: 1,
          removeOnComplete: { count: 250 },
          removeOnFail: { count: 1000 },
        },
      );
      activeWorkers.push(worker);

      worker.on('failed', async (job, err) => {
        try {
          if (!job?.data?.taskId) return;
          const attempts = job?.opts?.attempts || 1;
          if (job.attemptsMade < attempts) return;
          await Task.update(
            {
              status: 'FAILED',
              errorMessage: 'Image processing failed. Retry the task or contact an administrator.',
              queuePosition: null,
              currentStage: 'failed',
            },
            {
              where: {
                id: job.data.taskId,
                jobId: String(job.id),
                status: { [Op.in]: ['WAITING', 'ACTIVE'] },
              },
            },
          );
          console.error(`Worker ${workerId} failed job ${job.id}:`, err);
        } catch (error) {
          console.error(`Worker ${workerId} could not persist failure state for job ${job?.id}:`, error);
        }
      });

      worker.on('completed', (job) => {
        console.log(`Worker ${workerId} completed job ${job.id}.`);
      });

      worker.on('error', (err) => {
        console.error(`Worker ${workerId} runtime error:`, err);
      });

    });

    console.log(`Workers ready; listening for jobs on "${QUEUE_NAME}" queue.`);
  } catch (error) {
    console.error('Failed to start worker:', error);
    process.exit(1);
  }
};

startWorker();

let shuttingDown = false;
const shutdown = async (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; stopping workers gracefully.`);
  await Promise.all(activeWorkers.map((worker) => worker.close()));
  for (const [workerId, timer] of heartbeatTimers) {
    clearInterval(timer);
    await redisConnection.del(`worker:heartbeat:${workerId}`);
  }
  await redisConnection.quit();
  await sequelize.close();
};

process.once('SIGTERM', () => shutdown('SIGTERM').catch((error) => {
  console.error('Worker shutdown failed:', error);
  process.exitCode = 1;
}));
process.once('SIGINT', () => shutdown('SIGINT').catch((error) => {
  console.error('Worker shutdown failed:', error);
  process.exitCode = 1;
}));
