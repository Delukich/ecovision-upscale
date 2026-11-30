import jwt from 'jsonwebtoken';
import { Op } from 'sequelize';
import { Session, User } from '../models/index.js';
import { hashSessionToken } from '../utils/sessionToken.js';

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must be set to at least 32 characters.');
}

export const createAuthenticate = ({
  SessionModel = Session,
  UserModel = User,
  tokenService = jwt,
  jwtSecret = JWT_SECRET,
} = {}) => async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Authorization token is required.' });
  }

  const token = header.slice('Bearer '.length).trim();
  let decoded;
  try {
    decoded = tokenService.verify(token, jwtSecret, { algorithms: ['HS256'] });
  } catch (error) {
    return res.status(401).json({
      message: error.name === 'TokenExpiredError' ? 'Token expired.' : 'Invalid token.',
    });
  }

  try {
    const session = await SessionModel.findOne({
      where: {
        [Op.or]: [{ token: hashSessionToken(token) }, { token }],
        userId: decoded.sub,
        revokedAt: { [Op.is]: null },
        expiresAt: { [Op.gt]: new Date() },
      },
    });
    if (!session) {
      return res.status(401).json({ message: 'Session expired or revoked.' });
    }
    if (session.token === token) {
      await session.update({ token: hashSessionToken(token) });
    }

    const user = await UserModel.findByPk(decoded.sub);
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
    console.error('Authentication lookup failed:', error.name);
    return res.status(503).json({ message: 'Authentication service temporarily unavailable.' });
  }
};

export const authenticate = createAuthenticate();

export const requireAdmin = (req, res, next) => {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ message: 'Admin privileges required.' });
  }
  return next();
};
