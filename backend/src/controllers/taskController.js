import fs from 'fs/promises';
import path from 'path';
import { Op } from 'sequelize';
import { Task } from '../models/Task.js';
import { Result } from '../models/Result.js';
import { serializeTask } from '../utils/taskSerializer.js';
import { computeQueuePosition, estimateProcessingSeconds } from '../utils/queueHelpers.js';
import { validateImageConstraints } from '../utils/imageValidation.js';

const UPLOAD_DIR = process.env.UPLOAD_DIR || '/app/uploads';
const RESULTS_DIR = process.env.RESULTS_DIR || `${UPLOAD_DIR}/results`;
const MAX_FILE_SIZE_BYTES = Number.parseInt(process.env.MAX_UPLOAD_BYTES || `${5 * 1024 * 1024}`, 10);
const MAX_ACTIVE_TASKS_PER_USER = Number.parseInt(process.env.MAX_ACTIVE_TASKS_PER_USER || '3', 10);
const MAX_STORED_TASKS_PER_USER = Number.parseInt(process.env.MAX_STORED_TASKS_PER_USER || '50', 10);
const SUPPORTED_MIME_TYPES = (process.env.SUPPORTED_MIME_TYPES || 'image/jpeg,image/png').split(',');
const MAX_PIXEL_COUNT = Number.parseInt(process.env.MAX_PIXEL_COUNT || '20000000', 10);
const MAX_COMPLEXITY_SCORE = Number.parseInt(process.env.MAX_COMPLEXITY_SCORE || '80000000', 10);
const ALLOWED_SCALES = [2, 3, 4];

const resolveScale = (input) => {
  const parsed = Number.parseInt(`${input}`, 10);
  if (ALLOWED_SCALES.includes(parsed)) {
    return parsed;
  }
  throw new Error('Scale must be 2×, 3×, or 4×.');
};

const computeComplexityScore = ({ width, height, scale }) => width * height * scale * scale;

const TRIMMABLE_STATUSES = ['COMPLETED', 'FAILED', 'CANCELED'];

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

export const createTask = async (req, res, analysisQueue) => {
  const { file } = req;
  let scale = 2;

  try {
    scale = resolveScale(req.body?.scale ?? 2);
  } catch (scaleError) {
    if (file?.path) {
      await fs.unlink(file.path);
    }
    return res.status(400).json({ message: scaleError.message });
  }

  if (!file) {
    return res.status(400).json({ message: 'No image file uploaded.' });
  }

  if (file.size > MAX_FILE_SIZE_BYTES) {
    await fs.unlink(file.path);
    return res.status(400).json({ message: 'File exceeds the 5MB limit.' });
  }

  if (!SUPPORTED_MIME_TYPES.includes(file.mimetype)) {
    await fs.unlink(file.path);
    return res.status(400).json({ message: 'Only PNG or JPEG images are supported.' });
  }

  const activeTaskCount = await Task.count({
    where: {
      userId: req.user.id,
      status: {
        [Op.in]: ['WAITING', 'ACTIVE', 'QUEUED', 'PROCESSING'],
      },
    },
  });

  if (activeTaskCount >= MAX_ACTIVE_TASKS_PER_USER) {
    await fs.unlink(file.path);
    return res.status(429).json({ message: 'Active task limit reached. Cancel or wait for existing jobs to finish.' });
  }

  let metadata;
  try {
    metadata = await validateImageConstraints({
      filePath: file.path,
      maxPixels: MAX_PIXEL_COUNT,
    });
  } catch (constraintError) {
    await fs.unlink(file.path);
    return res.status(400).json({ message: constraintError.message });
  }

  const jobComplexity = computeComplexityScore({ width: metadata.width, height: metadata.height, scale });
  if (jobComplexity > MAX_COMPLEXITY_SCORE) {
    await fs.unlink(file.path);
    return res.status(400).json({ message: 'Image is too complex to upscale at the selected factor.' });
  }

  const estimatedDurationSec = estimateProcessingSeconds({
    totalPixels: metadata.totalPixels,
    scale,
  });
  const simulatedDurationMs = estimatedDurationSec * 1000;

  const queuedTask = await Task.create({
    userId: req.user.id,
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
  });

  try {
    const job = await analysisQueue.add(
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
        removeOnComplete: 100,
        removeOnFail: 1000,
      },
    );

    queuedTask.jobId = job.id;
    queuedTask.queuePosition = await computeQueuePosition(analysisQueue, job.id);
    const queueEtaSeconds = estimatedDurationSec * Math.max(1, queuedTask.queuePosition || 1);
    queuedTask.metadata = {
      ...(queuedTask.metadata || {}),
      timing: {
        ...(queuedTask.metadata?.timing || {}),
        queueEtaSeconds,
        simulatedDurationMs,
      },
    };
    await queuedTask.save();

    await trimHistoricalTasks(req.user.id);

    return res.status(202).json({
      task: serializeTask(queuedTask),
      queue: {
        position: queuedTask.queuePosition,
        estimatedSeconds: estimatedDurationSec,
        etaSeconds: queueEtaSeconds,
        scale,
      },
    });
  } catch (error) {
    console.error('Failed to enqueue job:', error);
    await queuedTask.destroy();
    await fs.unlink(file.path);
    return res.status(500).json({ message: 'Failed to enqueue job.' });
  }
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
    const task = await Task.findOne({
      where: { id, userId: req.user.id },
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

export const cancelTask = async (req, res, analysisQueue) => {
  const { id } = req.params;

  try {
    const task = await Task.findOne({
      where: { id, userId: req.user.id },
    });

    if (!task) {
      return res.status(404).json({ message: 'Task not found.' });
    }

    if (['COMPLETED', 'FAILED', 'CANCELED', 'CANCELLED'].includes(task.status)) {
      return res.status(400).json({ message: `Cannot cancel task in ${task.status} state.` });
    }

    if (task.jobId) {
      const job = await analysisQueue.getJob(task.jobId);
      if (job) {
        const state = await job.getState();
        if (state === 'waiting' || state === 'delayed') {
          await job.remove();
          task.jobId = null;
        } else {
          await job.updateData({
            ...job.data,
            cancelRequested: true,
          });
        }
      }
    }

    task.status = 'CANCELED';
    task.queuePosition = null;
    task.errorMessage = 'Cancelled by user.';
    task.currentStage = 'cancelled';
    await task.save();

    return res.status(200).json({ message: 'Task cancelled.', task: serializeTask(task) });
  } catch (error) {
    console.error('Error cancelling task:', error);
    return res.status(500).json({ message: 'Server error while cancelling task.' });
  }
};

export const downloadTaskResult = async (req, res) => {
  const { id } = req.params;

  try {
    const task = await Task.findOne({
      where: { id, userId: req.user.id },
      include: [{ model: Result, as: 'result' }],
    });

    if (!task) {
      return res.status(404).json({ message: 'Task not found.' });
    }

    if (!task.result?.outputPath) {
      return res.status(404).json({ message: 'Task output not available.' });
    }

    try {
      await fs.access(task.result.outputPath);
    } catch {
      return res.status(410).json({ message: 'Result file is no longer available.' });
    }

    const downloadName =
      task.result?.payload?.resultFile ||
      `result_${task.id}_upscaled${path.extname(task.result.outputPath) || '.png'}`;
    return res.download(task.result.outputPath, downloadName);
  } catch (error) {
    console.error('Error downloading result:', error);
    return res.status(500).json({ message: 'Server error while downloading result.' });
  }
};

export const getTaskResultJson = async (req, res) => {
  const { id } = req.params;

  try {
    const task = await Task.findOne({
      where: { id, userId: req.user.id },
      include: [{ model: Result, as: 'result' }],
    });

    if (!task) {
      return res.status(404).json({ message: 'Task not found.' });
    }

    const jsonPath = path.join(RESULTS_DIR, `result_${task.id}.json`);
    try {
      const file = await fs.readFile(jsonPath, 'utf8');
      res.setHeader('Content-Type', 'application/json');
      return res.status(200).send(file);
    } catch (readError) {
      if (readError.code !== 'ENOENT') {
        console.warn(`Failed to read stored result JSON for task ${task.id}:`, readError.message);
      }
      if (task.result) {
        return res.status(200).json({
          summary: task.result.summary,
          payload: task.result.payload,
        });
      }
      return res.status(404).json({ message: 'Result metadata unavailable.' });
    }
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

export const retryTask = async (req, res, analysisQueue) => {
  const { id } = req.params;

  try {
    const task = await Task.findOne({
      where: { id, userId: req.user.id },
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
      });
    } catch (constraintError) {
      return res.status(400).json({ message: constraintError.message });
    }

    if (task.result) {
      if (task.result.outputPath) {
        try {
          await fs.unlink(task.result.outputPath);
        } catch (artifactError) {
          if (artifactError.code !== 'ENOENT') {
            console.warn(`Failed to remove previous artifact for task ${task.id}:`, artifactError.message);
          }
        }
      }
      const jsonPath = path.join(RESULTS_DIR, `result_${task.id}.json`);
      try {
        await fs.unlink(jsonPath);
      } catch (jsonError) {
        if (jsonError.code !== 'ENOENT') {
          console.warn(`Failed to remove stored metadata for task ${task.id}:`, jsonError.message);
        }
      }
      await Result.destroy({ where: { taskId: task.id } });
      task.result = null;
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

    const job = await analysisQueue.add(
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
        removeOnComplete: 100,
        removeOnFail: 1000,
      },
    );

    task.jobId = job.id;
    task.status = 'WAITING';
    task.progress = 0;
    task.queuePosition = await computeQueuePosition(analysisQueue, job.id);
    const queueEtaSeconds = estimatedDurationSec * Math.max(1, task.queuePosition || 1);
    task.errorMessage = null;
    task.startedAt = null;
    task.completedAt = null;
    task.processingTimeMs = null;
    task.estimatedDurationSec = estimatedDurationSec;
    task.currentStage = 'queued';
    task.scale = scale;
    task.metadata = {
      ...(task.metadata || {}),
      processing: {
        ...(task.metadata?.processing || {}),
        stage: 'queued',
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
        queueEtaSeconds,
      },
    };
    await task.save();

    await task.reload({ include: [{ model: Result, as: 'result' }] });

    return res.status(202).json({
      task: serializeTask(task),
      queue: {
        position: task.queuePosition,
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
