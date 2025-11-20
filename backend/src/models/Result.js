import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../config/db.js';

class Result extends Model {}

Result.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    taskId: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    summary: {
      type: DataTypes.STRING(512),
      allowNull: true,
    },
    payload: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
    outputPath: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    artifactMimeType: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    previewImagePath: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    generatedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    sequelize,
    modelName: 'Result',
    timestamps: false,
    indexes: [{ fields: ['taskId'], unique: true }],
  },
);

export { Result };
