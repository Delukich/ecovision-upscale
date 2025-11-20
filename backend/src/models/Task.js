import { DataTypes, Model, Op } from 'sequelize';
import { sequelize } from '../config/db.js';

class Task extends Model {}

Task.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    status: {
      type: DataTypes.ENUM('WAITING', 'ACTIVE', 'COMPLETED', 'FAILED', 'CANCELED', 'QUEUED', 'PROCESSING', 'CANCELLED'),
      allowNull: false,
      defaultValue: 'WAITING',
    },
    progress: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
      validate: {
        min: 0,
        max: 100,
      },
    },
    jobId: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    estimatedDurationSec: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    queuePosition: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    fileName: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    filePath: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    fileSizeBytes: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    parameters: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
    scale: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 2,
      validate: {
        min: 2,
        max: 4,
      },
    },
    currentStage: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    startedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    completedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    processingTimeMs: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    workerId: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    errorMessage: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    metadata: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
  },
  {
    sequelize,
    modelName: 'Task',
    timestamps: true,
    indexes: [
      { fields: ['userId'] },
      { fields: ['status'] },
      { unique: true, fields: ['jobId'], where: { jobId: { [Op.ne]: null } } },
    ],
  },
);

export { Task };
