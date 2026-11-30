const normalizeStatus = (status) => {
  switch (status) {
    case 'QUEUED':
      return 'WAITING';
    case 'PROCESSING':
      return 'ACTIVE';
    case 'CANCELLED':
      return 'CANCELED';
    default:
      return status;
  }
};

const serializeMetadata = (metadata) => {
  if (!metadata || typeof metadata !== 'object' || !metadata.processing) {
    return metadata;
  }

  const processing = { ...metadata.processing };
  delete processing.executionId;
  return {
    ...metadata,
    processing,
  };
};

export const serializeTask = (task) => ({
  id: task.id,
  status: normalizeStatus(task.status),
  progress: task.progress,
  jobId: task.jobId,
  queuePosition: task.queuePosition,
  estimatedDurationSec: task.estimatedDurationSec,
  scale: task.scale,
  currentStage: task.currentStage,
  createdAt: task.createdAt,
  updatedAt: task.updatedAt,
  startedAt: task.startedAt,
  completedAt: task.completedAt,
  processingTimeMs: task.processingTimeMs,
  fileName: task.fileName,
  fileSizeBytes: task.fileSizeBytes,
  errorMessage: task.errorMessage,
  metadata: serializeMetadata(task.metadata),
  parameters: task.parameters,
  workerId: task.workerId,
  result: task.result
    ? {
        summary: task.result.summary,
        payload: task.result.payload,
        artifactMimeType: task.result.artifactMimeType,
        generatedAt: task.result.generatedAt,
      }
    : null,
});
