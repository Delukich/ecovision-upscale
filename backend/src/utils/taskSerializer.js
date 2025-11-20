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
  metadata: task.metadata,
  parameters: task.parameters,
  workerId: task.workerId,
  result: task.result
    ? {
        summary: task.result.summary,
        payload: task.result.payload,
        outputPath: task.result.outputPath,
        artifactMimeType: task.result.artifactMimeType,
        previewImagePath: task.result.previewImagePath,
        generatedAt: task.result.generatedAt,
      }
    : null,
});
