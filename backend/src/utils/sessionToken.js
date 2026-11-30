import { createHash } from 'crypto';

export const hashSessionToken = (token) =>
  createHash('sha256').update(token, 'utf8').digest('hex');
