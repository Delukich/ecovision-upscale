import { Router } from 'express';
import { loginUser, logoutUser, registerUser } from '../controllers/authController.js';
import { authenticate } from '../middleware/authMiddleware.js';
import { createRedisRateLimiter } from '../middleware/rateLimitMiddleware.js';

const router = Router();

router.post(
  '/register',
  createRedisRateLimiter({ windowSeconds: 900, maxRequests: 10, keyPrefix: 'register' }),
  registerUser,
);
router.post(
  '/login',
  createRedisRateLimiter({ windowSeconds: 900, maxRequests: 20, keyPrefix: 'login' }),
  loginUser,
);
router.post('/logout', authenticate, logoutUser);

export default router;
