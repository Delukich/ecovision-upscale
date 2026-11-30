import sharp from 'sharp';

const SUPPORTED_FORMATS = new Set(['jpeg', 'jpg', 'png']);

export const inspectImage = async (filePath) => {
  const instance = sharp(filePath, { failOn: 'error', limitInputPixels: 40_000_000 });
  const metadata = await instance.metadata();
  if (!metadata?.width || !metadata?.height) {
    throw new Error('Unable to determine image dimensions.');
  }
  const format = metadata.format?.toLowerCase();
  return {
    ...metadata,
    format,
    totalPixels: metadata.width * metadata.height,
  };
};

export const validateImageConstraints = async ({ filePath, maxPixels, maxWidth, maxHeight, mimeType }) => {
  const metadata = await inspectImage(filePath);

  if (!metadata.format || !SUPPORTED_FORMATS.has(metadata.format)) {
    throw new Error('Only PNG or JPEG images are supported.');
  }
  if (mimeType) {
    const normalizedMime = mimeType.toLowerCase();
    const actualMime = metadata.format === 'png' ? 'image/png' : 'image/jpeg';
    if (normalizedMime !== actualMime) {
      throw new Error('Uploaded file content does not match its declared image type.');
    }
  }

  if (metadata.totalPixels > maxPixels) {
    throw new Error(`Image exceeds ${maxPixels.toLocaleString()} pixels limit.`);
  }

  if (maxWidth && metadata.width > maxWidth) {
    throw new Error(`Image width exceeds ${maxWidth}px limit.`);
  }

  if (maxHeight && metadata.height > maxHeight) {
    throw new Error(`Image height exceeds ${maxHeight}px limit.`);
  }

  return metadata;
};
