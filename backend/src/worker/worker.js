import fs from 'fs/promises';
import path from 'path';
import BullMQ from 'bullmq';
import { redisConnection, waitForRedis } from '../config/redis.js';
import { connectDb } from '../config/db.js';
import { Task } from '../models/Task.js';
import { Result } from '../models/Result.js';
import { analyzeImage } from '../services/imageAnalysis.js';

const { Worker } = BullMQ;

const QUEUE_NAME = process.env.QUEUE_NAME || 'analysis';
const UPLOAD_DIR = process.env.UPLOAD_DIR || '/app/uploads';
const RESULTS_DIR = process.env.RESULTS_DIR || `${UPLOAD_DIR}/results`;
const ORIGINALS_DIR = process.env.ORIGINALS_DIR || `${UPLOAD_DIR}/originals`;
const HEARTBEAT_TTL_SECONDS = Number.parseInt(process.env.WORKER_HEARTBEAT_TTL || '30', 10);
const WORKER_BASE_NAME = process.env.WORKER_BASE_NAME || 'worker';
const WORKER_INSTANCE_COUNT = Number.parseInt(process.env.WORKER_INSTANCE_COUNT || '2', 10);
const HOSTNAME = process.env.HOSTNAME || `host-${process.pid}`;
const MIN_SIMULATED_MS = Number.parseInt(process.env.MIN_SIMULATED_MS || `${3 * 60 * 1000}`, 10);
const MAX_SIMULATED_MS = Number.parseInt(process.env.MAX_SIMULATED_MS || `${6 * 60 * 1000}`, 10);

class TaskCancellationError extends Error {
  constructor(message = 'Task cancelled by user.') {
    super(message);
    this.name = 'TaskCancellationError';
  }
}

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

const ensureTaskNotCancelled = async (taskId, job) => {
  if (job?.data?.cancelRequested) {
    throw new TaskCancellationError();
  }
  const task = await Task.findByPk(taskId);
  if (!task) {
    throw new Error(`Task ${taskId} not found.`);
  }
  if (task.status === 'CANCELED' || task.status === 'CANCELLED') {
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

const waitWithCancellation = async (taskId, durationMs, checkIntervalMs = 5000, job) => {
  let remaining = durationMs;
  while (remaining > 0) {
    const slice = Math.min(checkIntervalMs, remaining);
    await sleep(slice);
    remaining -= slice;
    await ensureTaskNotCancelled(taskId, job);
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const reportProgress = async (job, taskId, progress, stage) => {
  await ensureTaskNotCancelled(taskId, job);
  await job.updateProgress({ progress, stage });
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
    { where: { id: taskId } },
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

const runSimulatedProgress = async ({ job, taskId, durationMs, startingProgress = 60 }) => {
  if (durationMs <= 0) {
    return;
  }
  const steps = Math.max(6, Math.round(durationMs / 15000));
  const increment = durationMs / steps;
  const progressSpan = 100 - startingProgress;
  for (let i = 1; i <= steps; i += 1) {
    await waitWithCancellation(taskId, increment, Math.min(5000, increment), job);
    const percent = Math.min(100, Math.round(startingProgress + (progressSpan * i) / steps));
    let stage = 'refining';
    if (percent >= 95) {
      stage = 'finalizing';
    } else if (percent >= 80) {
      stage = 'cooldown';
    }
    await reportProgress(job, taskId, percent, stage);
  }
};

const archiveOriginalUpload = async ({ taskId, filePath, fileName }) => {
  await fs.mkdir(ORIGINALS_DIR, { recursive: true });
  const extension = path.extname(fileName || filePath) || '.img';
  const archivedName = `task_${taskId}_source${extension}`;
  const destination = path.join(ORIGINALS_DIR, archivedName);
  try {
    await fs.rename(filePath, destination);
  } catch (renameError) {
    await fs.copyFile(filePath, destination);
    await fs.unlink(filePath);
  }
  return destination;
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
  console.log(`Worker ${workerId} received job ${job.id} for task ${taskId} (${fileName})`);

  try {
    await fs.access(resolvedPath);
  } catch {
    await Task.update(
      {
        status: 'FAILED',
        errorMessage: `Input file missing at ${resolvedPath}`,
      },
      { where: { id: taskId } },
    );
    throw new Error(`Input file not found at ${resolvedPath}`);
  }

  let artifactPath;
  try {
    await ensureTaskNotCancelled(taskId, job);
    await Task.update(
      {
        status: 'ACTIVE',
        progress: 0,
        workerId,
        startedAt: new Date(),
        currentStage: 'processing',
      },
      { where: { id: taskId } },
    );

    await reportProgress(job, taskId, 0, 'starting');
    await reportProgress(job, taskId, 10, 'metadata');
    await reportProgress(job, taskId, 20, 'analysis');

    await reportProgress(job, taskId, 30, 'upscaling');
    const result = await analyzeImage({
      taskId,
      filePath: resolvedPath,
      originalFileName: fileName,
      mimetype,
      scale,
    });
    artifactPath = result.outputPath;

    await reportProgress(job, taskId, 40, 'enhancing');
    await reportProgress(job, taskId, 55, 'stabilizing');

    const task = await Task.findByPk(taskId);
    const startedAt = task?.startedAt ? new Date(task.startedAt) : new Date();
    const createdAt = task?.createdAt ? new Date(task.createdAt) : startedAt;
    const targetDurationMs = resolveSimulatedDurationMs(job);
    const elapsedMs = Date.now() - startedAt.getTime();
    const remainingMs = Math.max(0, targetDurationMs - elapsedMs);

    await runSimulatedProgress({ job, taskId, durationMs: remainingMs, startingProgress: 60 });
    await reportProgress(job, taskId, 100, 'completed');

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

    await writeResultJson({ taskId, summary, payload });

    await Result.upsert({
      taskId,
      summary,
      payload,
      outputPath: result.outputPath,
      artifactMimeType: 'image/png',
      previewImagePath: null,
      generatedAt: completedAt,
    });

    let archivedSourcePath = resolvedPath;
    try {
      archivedSourcePath = await archiveOriginalUpload({ taskId, filePath: resolvedPath, fileName });
    } catch (archiveError) {
      console.warn(`Failed to archive original upload for task ${taskId}:`, archiveError.message);
    }

    const nextMetadata = {
      ...(task?.metadata || {}),
      processing: {
        ...(task?.metadata?.processing || {}),
        stage: 'completed',
        scale: result.scale,
        originalResolution: payload.originalResolution,
        finalResolution: payload.finalResolution,
        complexityScore: task?.metadata?.processing?.complexityScore,
      },
      timing: {
        ...(task?.metadata?.timing || {}),
        processingDurationSeconds,
        queueWaitTimeSeconds,
        completedAt: payload.timestamp,
        simulatedDurationMs: targetDurationMs,
      },
    };

    await Task.update(
      {
        status: 'COMPLETED',
        progress: 100,
        errorMessage: null,
        completedAt,
        processingTimeMs,
        currentStage: 'completed',
        filePath: archivedSourcePath,
        metadata: nextMetadata,
      },
      { where: { id: taskId } },
    );

    console.log(`Worker ${workerId} completed task ${taskId}.`);
    return {
      ...result,
      completedAt,
      processingTimeMs,
      queueDurationMs,
    };
  } catch (error) {
    if (artifactPath) {
      try {
        await fs.unlink(artifactPath);
      } catch (cleanupError) {
        console.warn(`Unable to remove artifact for task ${taskId}:`, cleanupError.message);
      }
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
    await fs.mkdir(ORIGINALS_DIR, { recursive: true });
    console.log('Worker connected to database, bootstrapping queue processor.');
    const workerIds = resolveWorkerIds();
    workerIds.forEach((workerId) => {
      const heartbeatTimer = startHeartbeat(workerId);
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

      worker.on('failed', async (job, err) => {
        if (!job?.data?.taskId) return;
        const task = await Task.findByPk(job.data.taskId);
        const isCancelled = ['CANCELED', 'CANCELLED'].includes(task?.status) || /cancelled by user/i.test(err.message);
        if (isCancelled) {
          await Task.update(
            { status: 'CANCELED', errorMessage: 'Cancelled by user.', currentStage: 'cancelled' },
            { where: { id: job.data.taskId } },
          );
          console.warn(`Task ${job.data.taskId} was cancelled by user.`);
          return;
        }

        await Task.update(
          {
            status: 'FAILED',
            errorMessage: err.message || 'Analysis failed.',
            currentStage: 'failed',
          },
          { where: { id: job.data.taskId } },
        );
        console.error(`Worker ${workerId} failed job ${job?.id}:`, err);
      });

      worker.on('completed', (job) => {
        console.log(`Worker ${workerId} completed job ${job.id}.`);
      });

      worker.on('error', (err) => {
        console.error(`Worker ${workerId} runtime error:`, err);
      });

      process.on('SIGTERM', () => {
        clearInterval(heartbeatTimer);
      });
    });

    console.log(`Workers ready; listening for jobs on "${QUEUE_NAME}" queue.`);
  } catch (error) {
    console.error('Failed to start worker:', error);
    process.exit(1);
  }
};

startWorker();
