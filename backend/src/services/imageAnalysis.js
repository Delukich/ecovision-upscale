import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';

const RESULTS_DIR = process.env.RESULTS_DIR || '/app/uploads/results';
const SUPPORTED_FORMATS = new Set(['png', 'jpeg', 'jpg']);
const SUPPORTED_SCALES = new Set([2, 3, 4]);

const clampScale = (value) => {
  const parsed = Number.parseInt(`${value}`, 10);
  if (SUPPORTED_SCALES.has(parsed)) {
    return parsed;
  }
  return 2;
};

const defaultFileName = (scale) => `task-${Date.now()}-${Math.round(Math.random() * 1e6)}-x${scale}.png`;

export const analyzeImage = async ({
  taskId,
  filePath,
  originalFileName,
  mimetype,
  scale: inputScale = 2,
  outputFileName,
}) => {
  await fs.access(filePath);
  await fs.mkdir(RESULTS_DIR, { recursive: true });

  const scale = clampScale(inputScale);
  const baseProcessor = sharp(filePath, { failOn: 'error', limitInputPixels: 40_000_000 });
  const metadata = await baseProcessor.metadata();

  if (!metadata.width || !metadata.height) {
    throw new Error('Unable to read image dimensions.');
  }

  const format = metadata.format?.toLowerCase();
  if (!format || !SUPPORTED_FORMATS.has(format)) {
    throw new Error('Unsupported format during upscale.');
  }

  const originalWidth = metadata.width;
  const originalHeight = metadata.height;
  const upscaledWidth = Math.round(originalWidth * scale);
  const upscaledHeight = Math.round(originalHeight * scale);

  let pipeline = baseProcessor
    .clone()
    .resize(upscaledWidth, upscaledHeight, {
      kernel: sharp.kernel.cubic,
      fastShrinkOnLoad: false,
    })
    .withMetadata();

  pipeline = pipeline.sharpen({ sigma: 1.2, m1: 0.8, m2: 0.4 }).modulate({ saturation: 1.05, brightness: 1.015 });
  // libvips rank filters require the window to fit inside the image.
  // A valid 1×1 input becomes 2×2 at scale ×2, so skip the 3×3 median there.
  if (upscaledWidth >= 3 && upscaledHeight >= 3) {
    pipeline = pipeline.median(3);
  }

  pipeline = pipeline
    .blur(0.3)
    .linear(1.08, -8)
    .gamma(1.05);

  const workingBuffer = await pipeline.png({ compressionLevel: 8 }).toBuffer();
  let outputPath;
  try {
    const resultFileName = outputFileName || (taskId ? `result_${taskId}_upscaled.png` : defaultFileName(scale));
    outputPath = path.join(RESULTS_DIR, resultFileName);

    await fs.writeFile(outputPath, workingBuffer);

    return {
      scale,
      outputPath,
      resultFileName,
      original: { width: originalWidth, height: originalHeight },
      upscaled: { width: upscaledWidth, height: upscaledHeight },
      mimetype,
      sourceFile: originalFileName,
    };
  } catch (error) {
    if (outputPath) {
      try {
        await fs.unlink(outputPath);
      } catch {
        // best-effort cleanup
      }
    }
    throw error;
  }
};
