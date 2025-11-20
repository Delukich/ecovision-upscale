import jwt from 'jsonwebtoken';
import { Op } from 'sequelize';
import { Session, User } from '../models/index.js';

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  console.error('FATAL: JWT_SECRET missing before auth middleware wiring.');
  process.exit(1);
}

export const authenticate = async (req, res, next) => {
  const header = req.headers.authorization;

  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Authorization token is required.' });
  }

  const token = header.replace('Bearer ', '').trim();

  try {
    const decoded = jwt.verify(token, JWT_SECRET);

    const session = await Session.findOne({
      where: {
        token,
        userId: decoded.sub,
        revokedAt: { [Op.is]: null },
        expiresAt: { [Op.gt]: new Date() },
      },
    });

    if (!session) {
      return res.status(401).json({ message: 'Session expired or revoked.' });
    }

    const user = await User.findByPk(decoded.sub);

    if (!user) {
      return res.status(401).json({ message: 'User not found.' });
    }

    req.user = {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
    };

    req.token = token;
    return next();
  } catch (error) {
    console.error('Authentication error:', error.message);

    return res.status(401).json({
      message: error.name === 'TokenExpiredError' ? 'Token expired.' : 'Invalid token.',
    });
  }
};

export const requireAdmin = (req, res, next) => {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ message: 'Admin privileges required.' });
  }
  return next();
};
