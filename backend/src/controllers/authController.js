import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import { Op } from 'sequelize';
import { User } from '../models/User.js';
import { Session } from '../models/Session.js';
import { hashSessionToken } from '../utils/sessionToken.js';

const SALT_ROUNDS = Number.parseInt(process.env.BCRYPT_ROUNDS || '10', 10);
const SESSION_TTL_HOURS = Number.parseInt(process.env.SESSION_TTL_HOURS || '12', 10);
const ADMIN_INVITE_CODE = process.env.ADMIN_INVITE_CODE || null;
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must be set to at least 32 characters.');
}

export const validateRegistrationInput = (input = {}) => {
  const { username, email, password } =
    input && typeof input === 'object' ? input : {};
  if (typeof username !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
    return 'Username, email, and password are required.';
  }
  if (!/^[A-Za-z0-9_-]{3,32}$/.test(username.trim())) {
    return 'Username must be 3-32 characters and contain only letters, numbers, underscores, or hyphens.';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return 'A valid email address is required.';
  }
  const passwordBytes = Buffer.byteLength(password, 'utf8');
  if (password.length < 12 || passwordBytes > 72) {
    return 'Password must be at least 12 characters and no more than 72 UTF-8 bytes.';
  }
  return null;
};

export const createAuthController = ({
  UserModel = User,
  SessionModel = Session,
  passwordHasher = bcrypt,
  tokenService = jwt,
  jwtSecret = JWT_SECRET,
  sessionTtlHours = SESSION_TTL_HOURS,
  adminInviteCode = ADMIN_INVITE_CODE,
} = {}) => {
  const buildJwtPayload = (user) => ({
    sub: user.id,
    username: user.username,
    role: user.role,
    jti: randomUUID(),
  });

  const buildSessionExpiry = () => new Date(Date.now() + sessionTtlHours * 60 * 60 * 1000);

  const persistSession = async ({ user, token, req }) => {
    const expiresAt = buildSessionExpiry();
    await SessionModel.destroy({
      where: {
        userId: user.id,
        [Op.or]: [{ expiresAt: { [Op.lte]: new Date() } }, { revokedAt: { [Op.ne]: null } }],
      },
    });
    await SessionModel.create({
      userId: user.id,
      token: hashSessionToken(token),
      expiresAt,
      userAgent: req.get?.('user-agent') || 'unknown',
      ipAddress: req.ip,
    });
    return expiresAt;
  };

  const registerUser = async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const validationMessage = validateRegistrationInput({ username, email, password: body.password });
    if (validationMessage) {
      return res.status(400).json({ message: validationMessage });
    }

    try {
      const existingUser = await UserModel.findOne({
        where: { [Op.or]: [{ username }, { email }] },
      });
      if (existingUser) {
        return res.status(409).json({ message: 'Username or email already in use.' });
      }

      const hashedPassword = await passwordHasher.hash(body.password, SALT_ROUNDS);
      const shouldPromoteToAdmin = Boolean(
        adminInviteCode && body.adminCode && body.adminCode === adminInviteCode,
      );
      const newUser = await UserModel.create({
        username,
        email,
        password: hashedPassword,
        role: shouldPromoteToAdmin ? 'admin' : 'user',
      });
      const token = tokenService.sign(buildJwtPayload(newUser), jwtSecret, {
        expiresIn: `${sessionTtlHours}h`,
        algorithm: 'HS256',
      });
      const expiresAt = await persistSession({ user: newUser, token, req });

      return res.status(201).json({
        message: 'Registration successful.',
        user: { id: newUser.id, username: newUser.username, email: newUser.email, role: newUser.role },
        token,
        expiresAt,
      });
    } catch (error) {
      if (error.name === 'SequelizeUniqueConstraintError') {
        return res.status(409).json({ message: 'Username or email already in use.' });
      }
      console.error('Registration failed:', error.name);
      return res.status(500).json({ message: 'Server error during registration.' });
    }
  };

  const loginUser = async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = body.password;

    if (!username || typeof password !== 'string') {
      return res.status(400).json({ message: 'Username and password are required.' });
    }
    if (Buffer.byteLength(password, 'utf8') > 72) {
      return res.status(400).json({ message: 'Password must be no more than 72 UTF-8 bytes.' });
    }

    try {
      const user = await UserModel.findOne({ where: { username } });
      if (!user || !(await passwordHasher.compare(password, user.password))) {
        return res.status(401).json({ message: 'Invalid credentials.' });
      }

      const token = tokenService.sign(buildJwtPayload(user), jwtSecret, {
        expiresIn: `${sessionTtlHours}h`,
        algorithm: 'HS256',
      });
      user.lastLoginAt = new Date();
      await user.save();
      const expiresAt = await persistSession({ user, token, req });

      return res.status(200).json({
        message: 'Login successful.',
        user: { id: user.id, username: user.username, email: user.email, role: user.role },
        token,
        expiresAt,
      });
    } catch (error) {
      console.error('Login failed:', error.name);
      return res.status(500).json({ message: 'Server error during login.' });
    }
  };

  const logoutUser = async (req, res) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) {
      return res.status(400).json({ message: 'Missing token.' });
    }
    try {
      await SessionModel.update(
        { revokedAt: new Date() },
        { where: { [Op.or]: [{ token: hashSessionToken(token) }, { token }] } },
      );
      return res.status(204).send();
    } catch (error) {
      console.error('Logout failed:', error.name);
      return res.status(500).json({ message: 'Server error during logout.' });
    }
  };

  return { registerUser, loginUser, logoutUser };
};

const defaultAuthController = createAuthController();
export const registerUser = defaultAuthController.registerUser;
export const loginUser = defaultAuthController.loginUser;
export const logoutUser = defaultAuthController.logoutUser;
