import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../config/db.js';

class Task extends Model {}

Task.init({
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
  },
  // Optional: Link to a User model if you have authentication
  // userId: {
  //   type: DataTypes.INTEGER,
  //   allowNull: true, // or false if required
  // },
  status: {
    type: DataTypes.ENUM('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'), // Added CANCELLED
    allowNull: false,
    defaultValue: 'QUEUED',
  },
  progress: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
    validate: { // Ensure progress is between 0 and 100
      min: 0,
      max: 100,
    }
  },
  parameters: {
    type: DataTypes.JSONB, // Store input parameters (like filename, path)
    allowNull: true,
  },
  result: {
    type: DataTypes.JSONB, // Store the output/result of the analysis
    allowNull: true,
  },
  errorMessage: {
    type: DataTypes.TEXT, // Store error message if the task failed
    allowNull: true,
  },
  // Timestamps are handled automatically by Sequelize
}, {
  sequelize, // We need to pass the connection instance
  modelName: 'Task', // We need to choose the model name
  timestamps: true, // Adds createdAt and updatedAt fields
  // Optional: Define table name explicitly if needed
  // tableName: 'analysis_tasks',
});

// Optional: Define associations if you have a User model
// Task.belongsTo(User, { foreignKey: 'userId' });
// User.hasMany(Task, { foreignKey: 'userId' });

export { Task };