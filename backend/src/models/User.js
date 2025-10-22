import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../config/db.js';

class User extends Model {}

User.init({
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
  },
  username: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true, // Usernames must be unique
  },
  password: {
    type: DataTypes.STRING,
    allowNull: false,
    // In a real app, NEVER store plain text passwords. Use hashing (e.g., bcrypt).
  },
}, {
  sequelize,
  modelName: 'User',
  timestamps: true,
});

export { User };