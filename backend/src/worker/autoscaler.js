import { promisify } from 'util';
import { exec } from 'child_process';
import BullMQ from 'bullmq';
import { redisConnection } from '../config/redis.js';

const { Queue } = BullMQ;

const QUEUE_NAME = process.env.QUEUE_NAME || 'analysis';
const SCALE_INTERVAL_MS = Number.parseInt(process.env.AUTOSCALE_INTERVAL_MS || '15000', 10);
const MIN_WORKERS = Number.parseInt(process.env.MIN_WORKERS || '2', 10);
const MAX_WORKERS = Number.parseInt(process.env.MAX_WORKERS || '4', 10);
const WAITING_THRESHOLD = Number.parseInt(process.env.AUTOSCALE_WAITING_THRESHOLD || '3', 10);
const IDLE_COOLDOWN_MS = Number.parseInt(process.env.AUTOSCALE_IDLE_MS || `${3 * 60 * 1000}`, 10);
const COMPOSE_CMD = process.env.AUTOSCALE_COMPOSE_CMD || 'docker compose';
const COMPOSE_WORKDIR = process.env.AUTOSCALE_COMPOSE_PATH || '/workspace';
const TARGET_SERVICES = (process.env.AUTOSCALE_TARGET_SERVICES || 'worker')
  .split(',')
  .map((service) => service.trim())
  .filter(Boolean);

const execAsync = promisify(exec);
const queue = new Queue(QUEUE_NAME, { connection: redisConnection });

let currentWorkers = 0;
let lastNonEmptyAt = Date.now();

const scaleWorkers = async (target) => {
  if (target === currentWorkers || !TARGET_SERVICES.length) return;
  for (const service of TARGET_SERVICES) {
    const command = `${COMPOSE_CMD} up --scale ${service}=${target} --no-recreate -d`;
    try {
      const { stdout, stderr } = await execAsync(command, { cwd: COMPOSE_WORKDIR });
      if (stdout) console.log(stdout.trim());
      if (stderr) console.warn(stderr.trim());
      console.log(`Autoscaler set ${service} replicas to ${target}`);
    } catch (error) {
      console.error(`Autoscaler failed to scale ${service}:`, error.stderr || error.message);
      throw error;
    }
  }
  currentWorkers = target;
};

const monitorQueue = async () => {
  try {
    const counts = await queue.getJobCounts('waiting', 'active', 'delayed');
    const waiting = Number(counts.waiting ?? 0) + Number(counts.delayed ?? 0);
    const active = Number(counts.active ?? 0);

    if (waiting > 0 || active > 0) {
      lastNonEmptyAt = Date.now();
    }

    let desired = Math.max(MIN_WORKERS, currentWorkers);
    if (waiting > WAITING_THRESHOLD) {
      desired = Math.min(MAX_WORKERS, currentWorkers + 1);
    } else if (waiting === 0 && active === 0) {
      const idleFor = Date.now() - lastNonEmptyAt;
      if (idleFor >= IDLE_COOLDOWN_MS) {
        desired = Math.max(MIN_WORKERS, currentWorkers - 1);
      }
    }

    await scaleWorkers(desired);
  } catch (error) {
    console.error('Autoscaler monitoring loop failed:', error);
  }
};

const startAutoscaler = async () => {
  try {
    await queue.waitUntilReady();
    console.log('Autoscaler booted; monitoring BullMQ queue for scaling signals.');
    await monitorQueue();
    setInterval(monitorQueue, SCALE_INTERVAL_MS);
  } catch (error) {
    console.error('Autoscaler failed to initialize:', error);
    process.exit(1);
  }
};

startAutoscaler();
