const MIN_SIM_SECONDS = Number.parseInt(process.env.SIM_MIN_SECONDS || '180', 10);
const MAX_SIM_SECONDS = Number.parseInt(process.env.SIM_MAX_SECONDS || '360', 10);

export const estimateProcessingSeconds = ({ totalPixels = 1_000_000, scale = 2 } = {}) => {
  const pixelWeight = Math.min(1, totalPixels / 20_000_000);
  const scaleWeight = Math.min(1, (Math.max(2, scale) - 2) / 2);
  const blend = 0.4 * scaleWeight + 0.6 * pixelWeight;
  const normalized = 0.3 + 0.7 * blend;
  const duration = Math.round(MIN_SIM_SECONDS + (MAX_SIM_SECONDS - MIN_SIM_SECONDS) * normalized);
  return Math.max(MIN_SIM_SECONDS, Math.min(MAX_SIM_SECONDS, duration));
};

export const computeQueuePosition = async (queue, jobId) => {
  const waitingJobs = await queue.getWaiting();
  const index = waitingJobs.findIndex((job) => job.id === jobId);
  return index >= 0 ? index + 1 : 0;
};
