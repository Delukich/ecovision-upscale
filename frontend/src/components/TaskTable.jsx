import { Fragment } from 'react';
import ProgressBar from './ProgressBar.jsx';

const statusLabel = {
  WAITING: 'Waiting',
  ACTIVE: 'Active',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  CANCELED: 'Canceled',
  QUEUED: 'Waiting',
  PROCESSING: 'Active',
  CANCELLED: 'Canceled',
};

const formatResolution = (task) => {
  const payload = task.result?.payload;
  const original = payload?.originalResolution || (task.metadata?.processing?.originalResolution ?? null);
  const final = payload?.finalResolution || task.metadata?.processing?.finalResolution;
  if (original && final) {
    return `${original} → ${final}`;
  }
  return original || final || '—';
};

const formatSeconds = (seconds) => {
  if (!seconds && seconds !== 0) return '—';
  if (seconds < 60) return `${seconds.toFixed(0)}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes}m ${remainder.toFixed(0)}s` : `${minutes}m`;
};

const TaskTable = ({ tasks, onCancel, onDownload, onRetry, onViewJson }) => {
  if (!tasks.length) {
    return <p className="card__subtitle">No tasks submitted yet.</p>;
  }

  return (
    <table className="table">
      <thead>
        <tr>
          <th>ID</th>
          <th>Status</th>
          <th>Progress</th>
          <th>Scale</th>
          <th>Resolution</th>
          <th>Submitted</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        {tasks.map((task) => {
          const status = statusLabel[task.status] ?? task.status;
          const payload = task.result?.payload;
          const queueEta = task.metadata?.timing?.queueEtaSeconds;
          const queueLabel =
            task.queuePosition && queueEta
              ? `Queue #${task.queuePosition} · ${(queueEta / 60).toFixed(1)}m`
              : task.queuePosition
                ? `Queue #${task.queuePosition}`
                : null;
          const processingDuration =
            payload?.processingDurationSeconds ??
            (typeof task.processingTimeMs === 'number' ? Math.round(task.processingTimeMs / 1000) : null);
          const waitDuration = payload?.queueWaitTimeSeconds ?? task.metadata?.timing?.queueWaitTimeSeconds ?? null;
          return (
            <Fragment key={task.id}>
              <tr>
                <td>#{task.id}</td>
                <td>
                  <span className={`status status--${task.status.toLowerCase()}`}>{status}</span>
                  {queueLabel ? <span className="status__meta">{queueLabel}</span> : null}
                </td>
                <td>
                  <ProgressBar value={task.progress} />
                </td>
                <td>×{task.scale ?? task.metadata?.processing?.scale ?? 2}</td>
                <td>{formatResolution(task)}</td>
                <td>{new Date(task.createdAt).toLocaleString()}</td>
                <td>
                  <div className="table__actions">
                    {task.status === 'COMPLETED' ? (
                      <>
                        <button type="button" className="button button--secondary" onClick={() => onDownload(task)}>
                          Result
                        </button>
                        <button type="button" className="button button--secondary" onClick={() => onViewJson(task)}>
                          JSON
                        </button>
                      </>
                    ) : null}
                    {['WAITING', 'ACTIVE'].includes(task.status) ? (
                      <button type="button" className="button button--danger" onClick={() => onCancel(task.id)}>
                        Cancel
                      </button>
                    ) : null}
                    {['FAILED', 'COMPLETED', 'CANCELED'].includes(task.status) ? (
                      <button type="button" className="button button--secondary" onClick={() => onRetry(task.id)}>
                        Retry
                      </button>
                    ) : null}
                  </div>
                </td>
              </tr>
              <tr className="table__details">
                <td colSpan={7}>
                  <div className="table__details-grid">
                    <span>{task.fileName}</span>
                    {task.fileSizeBytes ? (
                      <span>{(task.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB</span>
                    ) : null}
                    {task.currentStage ? <span>Stage: {formatStage(task.currentStage)}</span> : null}
                    {processingDuration ? <span>Processing: {formatSeconds(processingDuration)}</span> : null}
                    {waitDuration ? <span>Queue wait: {formatSeconds(waitDuration)}</span> : null}
                    {payload?.resultFile ? <span>Result file: {payload.resultFile}</span> : null}
                    {task.result?.summary ? <span>{task.result.summary}</span> : null}
                    {task.errorMessage ? <span className="table__details-error">{task.errorMessage}</span> : null}
                  </div>
                </td>
              </tr>
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
};

export default TaskTable;
const stageLabel = {
  queued: 'Queued',
  processing: 'Processing',
  starting: 'Starting',
  metadata: 'Metadata',
  analysis: 'Analyzing',
  decoding: 'Decoding',
  upscaling: 'Upscaling',
  sharpen: 'Sharpening',
  denoise: 'Denoising',
  enhance: 'Enhancing',
  enhancing: 'Enhancing',
  refining: 'Refining',
  refinement: 'Refinement',
  saving: 'Saving',
  buffering: 'Buffering',
  iterating: 'Iterating',
  stabilizing: 'Stabilizing',
  cooldown: 'Cooldown',
  finalizing: 'Finalizing',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const formatStage = (stage) => stageLabel[stage] || stage;
