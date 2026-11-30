import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { validateImageConstraints } from '../src/utils/imageValidation.js';
import { serializeTask } from '../src/utils/taskSerializer.js';
import { estimateProcessingSeconds } from '../src/utils/queueHelpers.js';

const resultDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'ecovision-results-'));
process.env.RESULTS_DIR = resultDirectory;
const { analyzeImage } = await import('../src/services/imageAnalysis.js');

after(async () => {
  await fs.rm(resultDirectory, { recursive: true, force: true });
});

test('image validation accepts a real PNG and verifies MIME type', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecovision-test-'));
  const filePath = path.join(dir, 'sample.png');
  await sharp({ create: { width: 32, height: 24, channels: 3, background: '#336699' } }).png().toFile(filePath);

  const metadata = await validateImageConstraints({
    filePath,
    maxPixels: 20_000_000,
    mimeType: 'image/png',
  });

  assert.equal(metadata.format, 'png');
  assert.equal(metadata.width, 32);
  assert.equal(metadata.height, 24);
  await fs.rm(dir, { recursive: true, force: true });
});

test('image validation rejects declared MIME that differs from file content', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecovision-test-'));
  const filePath = path.join(dir, 'sample.png');
  await sharp({ create: { width: 16, height: 16, channels: 3, background: '#fff' } }).png().toFile(filePath);

  await assert.rejects(
    validateImageConstraints({ filePath, maxPixels: 20_000_000, mimeType: 'image/jpeg' }),
    /does not match/,
  );
  await fs.rm(dir, { recursive: true, force: true });
});

test('image validation rejects malformed content and pixel-limit bypasses', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecovision-test-'));
  try {
    const malformedPath = path.join(dir, 'malformed.png');
    await fs.writeFile(malformedPath, 'not an image');
    await assert.rejects(validateImageConstraints({ filePath: malformedPath, maxPixels: 1000 }));

    const oversizedPath = path.join(dir, 'oversized.png');
    await sharp({ create: { width: 40, height: 40, channels: 3, background: '#000' } }).png().toFile(oversizedPath);
    await assert.rejects(
      validateImageConstraints({ filePath: oversizedPath, maxPixels: 1000, mimeType: 'image/png' }),
      /pixels limit/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('image analysis upscales a 1x1 PNG without an oversized rank window', async () => {
  const inputPath = path.join(resultDirectory, 'tiny.png');
  const outputPath = path.join(resultDirectory, 'tiny-output.png');
  await sharp({ create: { width: 1, height: 1, channels: 3, background: '#336699' } })
    .png()
    .toFile(inputPath);

  const result = await analyzeImage({
    taskId: 99,
    filePath: inputPath,
    originalFileName: 'tiny.png',
    mimetype: 'image/png',
    scale: 2,
    outputFileName: path.basename(outputPath),
  });
  const output = await sharp(result.outputPath).metadata();

  assert.equal(output.width, 2);
  assert.equal(output.height, 2);
  await fs.rm(inputPath, { force: true });
  await fs.rm(outputPath, { force: true });
});

test('task serialization normalizes legacy task statuses', () => {
  const serialized = serializeTask({
    id: 7,
    status: 'PROCESSING',
    progress: 40,
    fileName: 'input.png',
    metadata: { processing: { executionId: 'private-execution-id', attemptsStarted: 2 } },
    result: { outputPath: 'C:\\private\\result.png', previewImagePath: 'C:\\private\\preview.png' },
  });

  assert.equal(serialized.status, 'ACTIVE');
  assert.equal(serialized.id, 7);
  assert.equal(serialized.metadata.processing.executionId, undefined);
  assert.equal(serialized.metadata.processing.attemptsStarted, 2);
  assert.equal('outputPath' in serialized.result, false);
  assert.equal('previewImagePath' in serialized.result, false);
});

test('processing estimate stays within configured bounds', () => {
  const estimate = estimateProcessingSeconds({ totalPixels: 20_000_000, scale: 4 });
  assert.ok(estimate >= 180);
  assert.ok(estimate <= 360);
});
