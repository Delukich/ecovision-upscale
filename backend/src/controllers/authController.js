import { User } from '../models/User.js';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';

const SALT_ROUNDS = 10;

// Якщо JWT_SECRET не заданий у .env — аварійно завершуємо
if (!process.env.JWT_SECRET) {
  console.error('🚨 JWT_SECRET is not set in environment variables!');
  process.exit(1);
}
const JWT_SECRET = process.env.JWT_SECRET;

// --- Реєстрація користувача ---
export const registerUser = async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ message: 'Username and password are required.' });
  }

  try {
    // Перевірка, чи користувач існує
    const existingUser = await User.findOne({ where: { username } });
    if (existingUser) {
      return res.status(409).json({ message: 'Username already taken.' });
    }

    // Хешування пароля
    const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

    // Створення нового користувача
    const newUser = await User.create({
      username,
      password: hashedPassword,
    });

    // Видаємо JWT токен
    const payload = { id: newUser.id, username: newUser.username };
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '1h' });

    return res.status(201).json({
      message: 'User registered successfully!',
      user: { id: newUser.id, username: newUser.username },
      token,
    });

  } catch (error) {
    console.error('❌ Error registering user:', error);
    return res.status(500).json({ message: 'Server error during registration.' });
  }
};

// --- Логін користувача ---
export const loginUser = async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ message: 'Username and password are required.' });
  }

  try {
    // Знаходимо користувача
    const user = await User.findOne({ where: { username } });
    if (!user) {
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    // Перевірка пароля
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    // Генерація токена
    const payload = { id: user.id, username: user.username };
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '1h' });

    return res.status(200).json({
      message: 'Login successful!',
      user: { id: user.id, username: user.username },
      token,
    });

  } catch (error) {
    console.error('❌ Error logging in user:', error);
    return res.status(500).json({ message: 'Server error during login.' });
  }
};
