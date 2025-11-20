import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { Op } from 'sequelize';
import { User } from '../models/User.js';
import { Session } from '../models/Session.js';

const SALT_ROUNDS = Number.parseInt(process.env.BCRYPT_ROUNDS || '10', 10);
const SESSION_TTL_HOURS = Number.parseInt(process.env.SESSION_TTL_HOURS || '12', 10);
const ADMIN_INVITE_CODE = process.env.ADMIN_INVITE_CODE || null;

if (!process.env.JWT_SECRET) {
  console.error('FATAL: JWT_SECRET is not set; authentication cannot start.');
  process.exit(1);
}

const JWT_SECRET = process.env.JWT_SECRET;

const buildJwtPayload = (user) => ({
  sub: user.id,
  username: user.username,
  role: user.role,
});

const buildSessionExpiry = () => {
  const expires = new Date();
  expires.setHours(expires.getHours() + SESSION_TTL_HOURS);
  return expires;
};

const persistSession = async ({ user, token, req }) => {
  const expiresAt = buildSessionExpiry();

  // Keep a rolling window of sessions per user and cleanup expired ones.
  await Session.destroy({
    where: {
      userId: user.id,
      [Op.or]: [{ expiresAt: { [Op.lte]: new Date() } }, { revokedAt: { [Op.ne]: null } }],
    },
  });

  await Session.create({
    userId: user.id,
    token,
    expiresAt,
    userAgent: req.get?.('user-agent') || 'unknown',
    ipAddress: req.ip,
  });

  return expiresAt;
};

export const registerUser = async (req, res) => {
  const { username, email, password, adminCode } = req.body;

  if (!username || !email || !password) {
    return res.status(400).json({ message: 'Username, email, and password are required.' });
  }

  try {
    const existingUser = await User.findOne({
      where: {
        [Op.or]: [{ username }, { email }],
      },
    });

    if (existingUser) {
      return res.status(409).json({ message: 'Username or email already in use.' });
    }

    const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
    // Allow bootstrapping an admin via one-time invite code while keeping default users scoped.
    const shouldPromoteToAdmin = Boolean(
      ADMIN_INVITE_CODE && adminCode && adminCode === ADMIN_INVITE_CODE,
    );

    const newUser = await User.create({
      username,
      email,
      password: hashedPassword,
      role: shouldPromoteToAdmin ? 'admin' : 'user',
    });

    const token = jwt.sign(buildJwtPayload(newUser), JWT_SECRET, {
      expiresIn: `${SESSION_TTL_HOURS}h`,
    });

    const expiresAt = await persistSession({ user: newUser, token, req });

    return res.status(201).json({
      message: 'Registration successful.',
      user: { id: newUser.id, username: newUser.username, email: newUser.email, role: newUser.role },
      token,
      expiresAt,
    });
  } catch (error) {
    console.error('Registration error:', error);
    return res.status(500).json({ message: 'Server error during registration.' });
  }
};

export const loginUser = async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ message: 'Username and password are required.' });
  }

  try {
    const user = await User.findOne({ where: { username } });

    if (!user) {
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    const token = jwt.sign(buildJwtPayload(user), JWT_SECRET, {
      expiresIn: `${SESSION_TTL_HOURS}h`,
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
    console.error('Login error:', error);
    return res.status(500).json({ message: 'Server error during login.' });
  }
};

export const logoutUser = async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];

  if (!token) {
    return res.status(400).json({ message: 'Missing token.' });
  }

  try {
    await Session.update(
      { revokedAt: new Date() },
      {
        where: {
          token,
        },
      },
    );
    return res.status(204).send();
  } catch (error) {
    console.error('Logout error:', error);
    return res.status(500).json({ message: 'Server error during logout.' });
  }
};
