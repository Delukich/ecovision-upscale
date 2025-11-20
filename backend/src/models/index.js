import { User } from './User.js';
import { Task } from './Task.js';
import { Result } from './Result.js';
import { Session } from './Session.js';

User.hasMany(Task, { foreignKey: 'userId', as: 'tasks' });
Task.belongsTo(User, { foreignKey: 'userId', as: 'user' });

Task.hasOne(Result, { foreignKey: 'taskId', as: 'result' });
Result.belongsTo(Task, { foreignKey: 'taskId', as: 'task' });

User.hasMany(Session, { foreignKey: 'userId', as: 'sessions' });
Session.belongsTo(User, { foreignKey: 'userId', as: 'user' });

export { User, Task, Result, Session };
