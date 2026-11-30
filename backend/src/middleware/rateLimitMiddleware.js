import { redisConnection } from '../config/redis.js';

export const createRedisRateLimiter = ({
  windowSeconds,
  maxRequests,
  keyPrefix,
  message = 'Too many requests. Please try again later.',
  redis = redisConnection,
}) => async (req, res, next) => {
  const identity = req.ip || req.socket?.remoteAddress || 'unknown';
  const key = `ratelimit:${keyPrefix}:${identity}`;
  try {
    const count = await redis.eval(
      "local count = redis.call('INCR', KEYS[1]); if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]); end; return count",
      1,
      key,
      windowSeconds,
    );
    if (count > maxRequests) {
      res.set('Retry-After', `${windowSeconds}`);
      return res.status(429).json({ message });
    }
    return next();
  } catch (error) {
    console.error(`Rate limiter unavailable for ${keyPrefix}:`, error.message);
    return res.status(503).json({ message: 'Request temporarily unavailable.' });
  }
};
