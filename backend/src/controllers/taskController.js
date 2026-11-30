import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import { Op } from 'sequelize';
import { Task } from '../models/Task.js';
import { Result } from '../models/Result.js';
import { User } from '../models/User.js';
import { sequelize } from '../config/db.js';
import { serializeTask } from '../utils/taskSerializer.js';
import { computeQueuePosition, estimateProcessingSeconds } from '../utils/queueHelpers.js';
import { validateImageConstraints } from '../utils/imageValidation.js';

const UPLOAD_DIR = process.env.UPLOAD_DIR || '/app/uploads';
const RESULTS_DIR = process.env.RESULTS_DIR || `${UPLOAD_DIR}/results`;
const MAX_FILE_SIZE_BYTES = Number.parseInt(process.env.MAX_UPLOAD_BYTES || `${5 * 1024 * 1024}`, 10);
const MAX_ACTIVE_TASKS_PER_USER = Number.parseInt(process.env.MAX_ACTIVE_TASKS_PER_USER || '3', 10);
const MAX_STORED_TASKS_PER_USER = Number.parseInt(process.env.MAX_STORED_TASKS_PER_USER || '50', 10);
const SUPPORTED_MIME_TYPES = (process.env.SUPPORTED_MIME_TYPES || 'image/jpeg,image/png')
  .split(',')
  .map((type) => type.trim().toLowerCase())
  .filter(Boolean);
const MAX_PIXEL_COUNT = Number.parseInt(process.env.MAX_PIXEL_COUNT || '20000000', 10);
const MAX_COMPLEXITY_SCORE = Number.parseInt(process.env.MAX_COMPLEXITY_SCORE || '80000000', 10);
const ALLOWED_SCALES = [2, 3, 4];

export const resolveScale = (input) => {
  const parsed = typeof input === 'number' || (typeof input === 'string' && /^\d+$/.test(input))
    ? Number(input)
    : NaN;
  if (ALLOWED_SCALES.includes(parsed)) {
    return parsed;
  }
  throw new Error('Scale must be 2×, 3×, or 4×.');
};

export const isValidTaskId = (id) => {
  const parsed = typeof id === 'number'
    ? id
    : typeof id === 'string' && /^[1-9]\d*$/.test(id)
      ? Number(id)
      : NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 2_147_483_647;
};

export const findOwnedTask = (taskModel, id, userId, options = {}) =>
  isValidTaskId(id)
    ? taskModel.findOne({
        ...options,
        where: { ...(options.where || {}), id: Number(id), userId },
      })
    : Promise.resolve(null);

export const isPathWithinDirectory = (candidate, directory) => {
  const resolvedCandidate = path.resolve(candidate);
  const resolvedDirectory = path.resolve(directory);
  return resolvedCandidate !== resolvedDirectory &&
    resolvedCandidate.startsWith(`${resolvedDirectory}${path.sep}`);
};

const removeUpload = async (filePath) => {
  if (!filePath) return;
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('Failed to remove rejected upload:', error.message);
    }
  }
};

const computeComplexityScore = ({ width, height, scale }) => width * height * scale * scale;

const TRIMMABLE_STATUSES = ['COMPLETED', 'FAILED', 'CANCELED'];
const ACTIVE_STATUSES = ['WAITING', 'ACTIVE', 'QUEUED', 'PROCESSING'];

class ActiveTaskLimitError extends Error {}

const trimHistoricalTasks = async (userId) => {
  const count = await Task.count({ where: { userId } });
  if (count <= MAX_STORED_TASKS_PER_USER) return;

  const overflow = count - MAX_STORED_TASKS_PER_USER;
  const oldest = await Task.findAll({
    where: {
      userId,
      status: {
        [Op.in]: TRIMMABLE_STATUSES,
      },
    },
    include: [{ model: Result, as: 'result' }],
    order: [['createdAt', 'ASC']],
    limit: overflow,
  });

  if (!oldest.length) return;

  await Promise.all(
    oldest.map(async (task) => {
      if (task.filePath) {
        try {
          await fs.unlink(task.filePath);
        } catch (err) {
          console.warn(`Could not remove archived file ${task.filePath}:`, err.message);
        }
      }
      if (task.result?.outputPath) {
        try {
          await fs.unlink(task.result.outputPath);
        } catch (err) {
          console.warn(`Could not remove upscaled artifact ${task.result.outputPath}:`, err.message);
        }
      }
      const jsonPath = path.join(RESULTS_DIR, `result_${task.id}.json`);
      try {
        await fs.unlink(jsonPath);
      } catch (err) {
        if (err.code !== 'ENOENT') {
          console.warn(`Could not remove stored metadata ${jsonPath}:`, err.message);
        }
      }
      await Result.destroy({ where: { taskId: task.id } });
      await task.destroy();
    }),
  );
};

export const createTask = async (req, res, analysisQueue, dependencies = {}) => {
  const {
    taskModel = Task,
    userModel = User,
    database = sequelize,
    imageValidator = validateImageConstraints,
  } = dependencies;
  const { file } = req;
  let scale = 2;

  try {
    scale = resolveScale(req.body?.scale ?? 2);
  } catch (scaleError) {
    await removeUpload(file?.path);
    return res.status(400).json({ message: scaleError.message });
  }

  if (!file) {
    return res.status(400).json({ message: 'No image file uploaded.' });
  }

  if (file.size > MAX_FILE_SIZE_BYTES) {
    await removeUpload(file.path);
    return res.status(400).json({ message: 'File exceeds the 5MB limit.' });
  }

  if (!SUPPORTED_MIME_TYPES.includes(file.mimetype)) {
    await removeUpload(file.path);
    return res.status(400).json({ message: 'Only PNG or JPEG images are supported.' });
  }

  let metadata;
  try {
    metadata = await imageValidator({
      filePath: file.path,
      maxPixels: MAX_PIXEL_COUNT,
      mimeType: file.mimetype,
    });
  } catch (constraintError) {
    await removeUpload(file.path);
    return res.status(400).json({ message: constraintError.message });
  }

  const jobComplexity = computeComplexityScore({ width: metadata.width, height: metadata.height, scale });
  if (jobComplexity > MAX_COMPLEXITY_SCORE) {
    await removeUpload(file.path);
    return res.status(400).json({ message: 'Image is too complex to upscale at the selected factor.' });
  }

  const estimatedDurationSec = estimateProcessingSeconds({
    totalPixels: metadata.totalPixels,
    scale,
  });
  const simulatedDurationMs = estimatedDurationSec * 1000;

  const jobId = randomUUID();
  let queuedTask;
  try {
    queuedTask = await database.transaction(async (transaction) => {
      await userModel.findByPk(req.user.id, { transaction, lock: transaction.LOCK.UPDATE });
      const activeTaskCount = await taskModel.count({
        where: { userId: req.user.id, status: { [Op.in]: ACTIVE_STATUSES } },
        transaction,
      });
      if (activeTaskCount >= MAX_ACTIVE_TASKS_PER_USER) {
        throw new ActiveTaskLimitError();
      }

      return taskModel.create({
        userId: req.user.id,
        jobId,
        status: 'WAITING',
        progress: 0,
        fileName: file.originalname,
        filePath: path.resolve(file.path),
        fileSizeBytes: file.size,
        estimatedDurationSec,
        scale,
        currentStage: 'queued',
        parameters: {
          mimetype: file.mimetype,
          format: metadata.format,
          width: metadata.width,
          height: metadata.height,
          totalPixels: metadata.totalPixels,
          scale,
          complexityScore: jobComplexity,
        },
        metadata: {
          estimatedDurationSec,
          image: {
            format: metadata.format,
            width: metadata.width,
            height: metadata.height,
            totalPixels: metadata.totalPixels,
          },
          processing: {
            stage: 'queued',
            attemptsStarted: 0,
            executionId: null,
            scale,
            originalResolution: `${metadata.width}x${metadata.height}`,
            finalResolution: `${metadata.width * scale}x${metadata.height * scale}`,
            complexityScore: jobComplexity,
          },
          timing: {
            estimatedDurationSec,
            simulatedDurationMs,
          },
        },
      }, { transaction });
    });
  } catch (error) {
    await removeUpload(file.path);
    if (error instanceof ActiveTaskLimitError) {
      return res.status(429).json({ message: 'Active task limit reached. Cancel or wait for existing jobs to finish.' });
    }
    throw error;
  }

  let job;
  try {
    job = await analysisQueue.add(
      'analyze-image',
      {
        taskId: queuedTask.id,
        userId: req.user.id,
        filePath: path.resolve(file.path),
        fileName: file.originalname,
        mimetype: file.mimetype,
        format: metadata.format,
        width: metadata.width,
        height: metadata.height,
        totalPixels: metadata.totalPixels,
        estimatedDurationSec,
        scale,
        simulatedDurationMs,
        complexityScore: jobComplexity,
        queuedAt: queuedTask.createdAt?.toISOString?.() || new Date().toISOString(),
      },
      {
        jobId,
        removeOnComplete: 100,
        removeOnFail: 1000,
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
      },
    );
  } catch (error) {
    console.error('Failed to enqueue job:', error);
    await queuedTask.destroy();
    await removeUpload(file.path);
    return res.status(500).json({ message: 'Failed to enqueue job.' });
  }

  let queueEtaSeconds = null;
  try {
    let queuePosition = null;
    queuePosition = await computeQueuePosition(analysisQueue, job.id);
    queueEtaSeconds = estimatedDurationSec * Math.max(1, queuePosition || 1);
    const metadataWithEta = {
      ...(queuedTask.metadata || {}),
      timing: {
        ...(queuedTask.metadata?.timing || {}),
        queueEtaSeconds,
        simulatedDurationMs,
      },
    };
    const [updated] = await taskModel.update(
      { queuePosition, metadata: metadataWithEta },
      { where: { id: queuedTask.id, jobId, status: 'WAITING' } },
    );
    if (updated) {
      queuedTask.queuePosition = queuePosition;
      queuedTask.metadata = metadataWithEta;
    }
  } catch (error) {
    console.warn(`Could not calculate queue position for task ${queuedTask.id}:`, error.message);
  }

  try {
    await trimHistoricalTasks(req.user.id);
  } catch (error) {
    console.warn(`Could not trim task history for user ${req.user.id}:`, error.message);
  }

  return res.status(202).json({
    task: serializeTask(queuedTask),
    queue: {
      position: queuedTask.queuePosition,
      estimatedSeconds: estimatedDurationSec,
      etaSeconds: queueEtaSeconds,
      scale,
    },
  });
};

export const getTasks = async (req, res) => {
  try {
    const tasks = await Task.findAll({
      where: { userId: req.user.id },
      include: [{ model: Result, as: 'result' }],
      order: [['createdAt', 'DESC']],
    });

    return res.status(200).json(tasks.map(serializeTask));
  } catch (error) {
    console.error('Error fetching tasks:', error);
    return res.status(500).json({ message: 'Server error while fetching tasks.' });
  }
};

export const getTaskById = async (req, res) => {
  const { id } = req.params;

  try {
    const task = await findOwnedTask(Task, id, req.user.id, {
      include: [{ model: Result, as: 'result' }],
    });

    if (!task) {
      return res.status(404).json({ message: 'Task not found.' });
    }

    return res.status(200).json(serializeTask(task));
  } catch (error) {
    console.error('Error retrieving task:', error);
    return res.status(500).json({ message: 'Server error while retrieving task.' });
  }
};

export const cancelTask = async (req, res, analysisQueue, taskModel = Task) => {
  const { id } = req.params;

  try {
    const task = await findOwnedTask(taskModel, id, req.user.id);

    if (!task) {
      return res.status(404).json({ message: 'Task not found.' });
    }

    const [updated] = await taskModel.update(
      {
        status: 'CANCELED',
        queuePosition: null,
        errorMessage: 'Cancelled by user.',
        currentStage: 'cancelled',
      },
      {
        where: {
          id,
          userId: req.user.id,
          status: { [Op.in]: ['WAITING', 'ACTIVE', 'QUEUED', 'PROCESSING'] },
        },
      },
    );
    if (!updated) {
      return res.status(400).json({ message: `Cannot cancel task in ${task.status} state.` });
    }

    if (task.jobId) {
      try {
        const job = await analysisQueue.getJob(task.jobId);
        if (job) {
          const state = await job.getState();
          if (state === 'waiting' || state === 'delayed') {
            await job.remove();
          } else {
            await job.updateData({ ...job.data, cancelRequested: true });
          }
        }
      } catch (queueError) {
        console.warn(`Task ${id} is cancelled in the database; queue cleanup will be retried by the worker:`, queueError.message);
      }
    }

    await task.reload();

    return res.status(200).json({ message: 'Task cancelled.', task: serializeTask(task) });
  } catch (error) {
    console.error('Error cancelling task:', error);
    return res.status(500).json({ message: 'Server error while cancelling task.' });
  }
};

export const downloadTaskResult = async (req, res, { taskModel = Task, resultsDir = RESULTS_DIR } = {}) => {
  const { id } = req.params;

  try {
    const task = await findOwnedTask(taskModel, id, req.user.id, {
      include: [{ model: Result, as: 'result' }],
    });

    if (!task) {
      return res.status(404).json({ message: 'Task not found.' });
    }

    if (task.status !== 'COMPLETED') {
      return res.status(404).json({ message: 'Task output not available.' });
    }

    if (!task.result?.outputPath) {
      return res.status(404).json({ message: 'Task output not available.' });
    }
    const resolvedOutput = path.resolve(task.result.outputPath);
    if (!isPathWithinDirectory(resolvedOutput, resultsDir)) {
      return res.status(404).json({ message: 'Task output not available.' });
    }

    try {
      await fs.access(resolvedOutput);
    } catch {
      return res.status(410).json({ message: 'Result file is no longer available.' });
    }

    const storedName = task.result?.payload?.resultFile;
    const downloadName = path.basename(
      typeof storedName === 'string' && storedName.trim()
        ? storedName
        : `result_${task.id}_upscaled${path.extname(task.result.outputPath) || '.png'}`,
    );
    return res.download(resolvedOutput, downloadName, (error) => {
      if (!error || res.headersSent) return;
      if (error.code === 'ENOENT') {
        res.status(410).json({ message: 'Result file is no longer available.' });
      } else {
        console.error('Error streaming result download:', error);
        res.status(500).json({ message: 'Server error while downloading result.' });
      }
    });
  } catch (error) {
    console.error('Error downloading result:', error);
    return res.status(500).json({ message: 'Server error while downloading result.' });
  }
};

export const getTaskResultJson = async (req, res) => {
  const { id } = req.params;

  try {
    const task = await findOwnedTask(Task, id, req.user.id, {
      include: [{ model: Result, as: 'result' }],
    });

    if (!task) {
      return res.status(404).json({ message: 'Task not found.' });
    }
    if (task.status !== 'COMPLETED') {
      return res.status(404).json({ message: 'Result metadata is not available.' });
    }

    if (task.result) {
      return res.status(200).json({
        summary: task.result.summary,
        payload: task.result.payload,
      });
    }
    return res.status(404).json({ message: 'Result metadata unavailable.' });
  } catch (error) {
    console.error('Error retrieving JSON result:', error);
    return res.status(500).json({ message: 'Server error while retrieving result metadata.' });
  }
};

export const getQueueMetrics = async (req, res, analysisQueue) => {
  try {
    const counts = await analysisQueue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed');
    return res.status(200).json(counts);
  } catch (error) {
    console.error('Error fetching queue metrics:', error);
    return res.status(500).json({ message: 'Server error while fetching metrics.' });
  }
};

export const retryTask = async (req, res, analysisQueue, taskModel = Task) => {
  const { id } = req.params;

  try {
    const task = await findOwnedTask(taskModel, id, req.user.id, {
      include: [{ model: Result, as: 'result' }],
    });

    if (!task) {
      return res.status(404).json({ message: 'Task not found.' });
    }

    if (['WAITING', 'ACTIVE', 'QUEUED', 'PROCESSING'].includes(task.status)) {
      return res.status(400).json({ message: 'Task is already queued or running.' });
    }

    try {
      await fs.access(task.filePath);
    } catch {
      return res.status(410).json({ message: 'Original upload is no longer available for reprocessing.' });
    }

    let metadata;
    try {
      metadata = await validateImageConstraints({
        filePath: task.filePath,
        maxPixels: MAX_PIXEL_COUNT,
        mimeType: task.parameters?.mimetype,
      });
    } catch (constraintError) {
      return res.status(400).json({ message: constraintError.message });
    }

    const scale = task.scale || task.metadata?.processing?.scale || 2;
    const jobComplexity = computeComplexityScore({ width: metadata.width, height: metadata.height, scale });
    if (jobComplexity > MAX_COMPLEXITY_SCORE) {
      return res.status(400).json({ message: 'Image is too complex to retry at the current scale.' });
    }

    const estimatedDurationSec = estimateProcessingSeconds({
      totalPixels: metadata.totalPixels,
      scale,
    });
    const simulatedDurationMs = estimatedDurationSec * 1000;
    const jobId = randomUUID();
    const queueMetadata = {
      ...(task.metadata || {}),
      processing: {
        ...(task.metadata?.processing || {}),
        stage: 'queued',
        attemptsStarted: 0,
        executionId: null,
        scale,
        originalResolution: `${metadata.width}x${metadata.height}`,
        finalResolution: `${metadata.width * scale}x${metadata.height * scale}`,
        complexityScore: jobComplexity,
      },
      image: {
        ...(task.metadata?.image || {}),
        width: metadata.width,
        height: metadata.height,
        totalPixels: metadata.totalPixels,
        format: metadata.format,
      },
      timing: {
        ...(task.metadata?.timing || {}),
        estimatedDurationSec,
        simulatedDurationMs,
        queueEtaSeconds: null,
      },
    };
    const [claimed] = await taskModel.update(
      {
        jobId,
        status: 'WAITING',
        progress: 0,
        queuePosition: null,
        errorMessage: null,
        startedAt: null,
        completedAt: null,
        processingTimeMs: null,
        estimatedDurationSec,
        currentStage: 'queued',
        scale,
        metadata: queueMetadata,
      },
      {
        where: {
          id: task.id,
          userId: req.user.id,
          status: { [Op.in]: TRIMMABLE_STATUSES },
        },
      },
    );
    if (!claimed) {
      return res.status(409).json({ message: 'Task state changed. Refresh and retry again.' });
    }

    let job;
    try {
      job = await analysisQueue.add(
        'analyze-image',
        {
          taskId: task.id,
          userId: req.user.id,
          filePath: task.filePath,
          fileName: task.fileName,
          mimetype: task.parameters?.mimetype,
          format: task.parameters?.format,
          width: metadata.width,
          height: metadata.height,
          totalPixels: metadata.totalPixels,
          estimatedDurationSec,
          scale,
          simulatedDurationMs,
          complexityScore: jobComplexity,
          queuedAt: new Date().toISOString(),
        },
        {
          jobId,
          removeOnComplete: 100,
          removeOnFail: 1000,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
        },
      );
    } catch (queueError) {
      await taskModel.update(
        { status: 'FAILED', currentStage: 'failed', errorMessage: 'Failed to enqueue retry.' },
        { where: { id: task.id, jobId, status: 'WAITING' } },
      );
      console.error(`Failed to enqueue retry for task ${task.id}:`, queueError);
      return res.status(503).json({ message: 'Retry could not be queued. Please try again.' });
    }

    let queuePosition = null;
    let queueEtaSeconds = null;
    try {
      queuePosition = await computeQueuePosition(analysisQueue, job.id);
      queueEtaSeconds = estimatedDurationSec * Math.max(1, queuePosition || 1);
      queueMetadata.timing.queueEtaSeconds = queueEtaSeconds;
      await taskModel.update(
        { queuePosition, metadata: queueMetadata },
        { where: { id: task.id, jobId, status: 'WAITING' } },
      );
    } catch (queueError) {
      console.warn(`Could not calculate queue position for task ${task.id}:`, queueError.message);
    }

    await task.reload({ include: [{ model: Result, as: 'result' }] });

    return res.status(202).json({
      task: serializeTask(task),
      queue: {
        position: task.queuePosition ?? queuePosition,
        estimatedSeconds: estimatedDurationSec,
        etaSeconds: queueEtaSeconds,
        scale: task.scale || task.metadata?.processing?.scale || 2,
      },
    });
  } catch (error) {
    console.error('Error retrying task:', error);
    return res.status(500).json({ message: 'Server error while retrying task.' });
  }
};
