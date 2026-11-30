import { sequelize } from '../config/db.js';
import { Task } from '../models/Task.js';

export class TaskCancellationError extends Error {
  constructor(message = 'Task cancelled by user.') {
    super(message);
    this.name = 'TaskCancellationError';
  }
}

export class StaleTaskError extends Error {
  constructor() {
    super('Task execution has been superseded.');
    this.name = 'StaleTaskError';
  }
}

export const claimExecution = async ({
  taskId,
  jobId,
  workerId,
  executionId,
  database = sequelize,
  taskModel = Task,
}) =>
  database.transaction(async (transaction) => {
    const task = await taskModel.findByPk(taskId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!task || String(task.jobId) !== String(jobId)) return null;
    if (task.status === 'CANCELED' || task.status === 'CANCELLED') {
      throw new TaskCancellationError();
    }
    if (!['WAITING', 'ACTIVE'].includes(task.status)) return null;

    const startedAt = task.startedAt || new Date();
    const metadata = {
      ...(task.metadata || {}),
      processing: {
        ...(task.metadata?.processing || {}),
        executionId,
        attemptsStarted: (task.metadata?.processing?.attemptsStarted || 0) + 1,
      },
    };
    await task.update(
      {
        status: 'ACTIVE',
        progress: 0,
        workerId,
        startedAt,
        currentStage: 'processing',
        metadata,
      },
      { transaction },
    );
    return { startedAt, createdAt: task.createdAt };
  });
