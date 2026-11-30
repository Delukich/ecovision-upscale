
import { Fragment } from "react";
import ProgressBar from "./ProgressBar.jsx";

const statusLabel = {
  WAITING: "Waiting",
  ACTIVE: "Active",
  COMPLETED: "Completed",
  FAILED: "Failed",
  CANCELED: "Canceled",
  QUEUED: "Waiting",
  PROCESSING: "Active",
  CANCELLED: "Canceled",
};

const formatResolution = (task) => {
  const payload = task.result?.payload;

  const original =
    payload?.originalResolution ||
    task.metadata?.processing?.originalResolution ||
    null;

  const final =
    payload?.finalResolution ||
    task.metadata?.processing?.finalResolution;

  if (original && final) {
    return `${original} → ${final}`;
  }

  return original || final || "—";
};

const formatDateTime = (value) => {
  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date);
};

const TaskTable = ({
  tasks,
  onCancel,
  onDownload,
  onRetry,
  onViewJson,
  pendingTaskIds = new Set(),
  downloadingTaskIds = new Set(),
  jsonPreview,
  metadataLoading,
  metadataError,
}) => {
  if (!tasks.length) {
    return (
      <p className="card__subtitle">
        No tasks yet. Upload an image to get started.
      </p>
    );
  }

  return (
    <div
      className="table-scroll"
      role="region"
      aria-label="Task history"
      tabIndex={0}
    >
      <table className="table">
        <caption className="sr-only">
          Your submitted image-processing tasks
        </caption>

        <thead>
          <tr>
            <th scope="col">ID</th>
            <th scope="col">Status</th>
            <th scope="col">Progress</th>
            <th scope="col">Scale</th>
            <th scope="col">Resolution</th>
            <th scope="col">Submitted</th>
            <th scope="col" className="table__actions-column">
              Actions
            </th>
          </tr>
        </thead>

        <tbody>
          {tasks.map((task) => {
            const status =
              statusLabel[task.status] ??
              (typeof task.status === "string"
                ? task.status
                    .toLowerCase()
                    .replace(/_/g, " ")
                    .replace(/\b\w/g, (letter) =>
                      letter.toUpperCase(),
                    )
                : "Unknown");

            const queueEta =
              task.metadata?.timing?.queueEtaSeconds;
            const resultPayload =
              task.result?.payload || jsonPreview?.payload?.payload || {};

            const queueLabel =
              task.queuePosition && queueEta
                ? `Position #${task.queuePosition} · ETA ${(queueEta / 60).toFixed(1)} min`
                : task.queuePosition
                  ? `Position #${task.queuePosition}`
                  : null;

            const taskBusy = pendingTaskIds.has(task.id);
            const metadataOpen = jsonPreview?.taskId === task.id;

            return (
              <Fragment key={task.id}>
                <tr>
                  <td data-label="ID">#{task.id}</td>

                  <td data-label="Status">
                    <span
                      className={`status status--${String(
                        task.status || "unknown",
                      ).toLowerCase()}`}
                    >
                      {status}
                    </span>

                    {queueLabel ? (
                      <span className="status__meta">
                        {queueLabel}
                      </span>
                    ) : null}
                  </td>

                  <td data-label="Progress">
                    <ProgressBar
                      value={task.progress}
                      label={`Progress for task ${task.id}`}
                    />
                  </td>

                  <td data-label="Scale">
                    ×
                    {task.scale ??
                      task.metadata?.processing?.scale ??
                      2}
                  </td>

                  <td data-label="Resolution">{formatResolution(task)}</td>

                  <td data-label="Submitted">{formatDateTime(task.createdAt)}</td>

                  <td className="table__actions-column" data-label="Actions">
                    <div className="table__actions">
                      {task.status === "COMPLETED" ? (
                        <>
                          <button
                            type="button"
                            className="button button--secondary"
                            onClick={() => onDownload(task)}
                            disabled={taskBusy}
                            aria-label={`Download result for task ${task.id}`}
                          >
                            {downloadingTaskIds.has(task.id)
                              ? "Downloading…"
                              : "Download"}
                          </button>

                          <button
                            type="button"
                            className={`button button--secondary ${
                              metadataOpen
                                ? "button--metadata-active"
                                : ""
                            }`}
                            onClick={() => onViewJson(task)}
                            aria-expanded={metadataOpen}
                            aria-controls={
                              metadataOpen ? `task-metadata-${task.id}` : undefined
                            }
                            aria-label={
                              metadataOpen
                                ? `Hide result metadata for task ${task.id}`
                                : `View result metadata for task ${task.id}`
                            }
                          >
                            {metadataOpen
                              ? "Hide metadata"
                              : "Metadata"}
                          </button>
                        </>
                      ) : null}

                      {["WAITING", "ACTIVE"].includes(task.status) ? (
                        <button
                          type="button"
                          className="button button--danger"
                          onClick={() => onCancel(task.id)}
                          disabled={taskBusy}
                          aria-label={`Cancel task ${task.id}`}
                        >
                          {taskBusy ? "Updating…" : "Cancel"}
                        </button>
                      ) : null}

                      {["FAILED", "COMPLETED", "CANCELED"].includes(
                        task.status,
                      ) ? (
                        <button
                          type="button"
                          className="button button--secondary"
                          onClick={() => onRetry(task.id)}
                          disabled={taskBusy}
                          aria-label={`Retry task ${task.id}`}
                        >
                          {taskBusy ? "Updating…" : "Retry"}
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>

                {metadataOpen ? (
                  <tr className="table__details">
                    <td colSpan={7}>
                      <section
                        className="table__metadata"
                        id={`task-metadata-${task.id}`}
                        aria-label={`Result metadata for task ${task.id}`}
                      >
                        <div className="table__metadata-header">
                          <h3 className="table__metadata-title">
                            Result metadata · Task #{task.id}
                          </h3>
                        </div>

                        <dl className="table__metadata-grid">
                          <div><dt>Input file</dt><dd>{task.fileName || "—"}</dd></div>
                          <div><dt>File size</dt><dd>{task.fileSizeBytes ? `${(task.fileSizeBytes / 1024 / 1024).toFixed(2)} MB` : "—"}</dd></div>
                          <div><dt>File format</dt><dd>{task.parameters?.format?.toUpperCase() || task.parameters?.mimetype || "—"}</dd></div>
                          <div><dt>Input dimensions</dt><dd>{resultPayload.originalResolution || task.metadata?.processing?.originalResolution || "—"}</dd></div>
                          <div><dt>Submitted</dt><dd>{formatDateTime(task.createdAt)}</dd></div>
                          <div><dt>Processing stage</dt><dd>{task.currentStage || "—"}</dd></div>
                          <div><dt>Queue position</dt><dd>{task.queuePosition ?? "—"}</dd></div>
                          <div><dt>Queue estimate</dt><dd>{queueEta ? `${Math.ceil(queueEta / 60)} min` : "—"}</dd></div>
                          <div><dt>Queue wait</dt><dd>{resultPayload.queueWaitTimeSeconds != null ? `${resultPayload.queueWaitTimeSeconds} s` : "—"}</dd></div>
                          <div><dt>Started</dt><dd>{formatDateTime(task.startedAt)}</dd></div>
                          <div><dt>Completed</dt><dd>{formatDateTime(task.completedAt)}</dd></div>
                          <div><dt>Processing duration</dt><dd>{resultPayload.processingDurationSeconds != null ? `${resultPayload.processingDurationSeconds} s` : task.processingTimeMs ? `${(task.processingTimeMs / 1000).toFixed(1)} s` : "—"}</dd></div>
                          <div><dt>Output</dt><dd>{resultPayload.finalResolution || formatResolution(task)}</dd></div>
                          <div><dt>Result summary</dt><dd>{jsonPreview?.payload?.summary ?? task.result?.summary ?? "—"}</dd></div>
                          {task.errorMessage ? <div><dt>Error</dt><dd>{task.errorMessage}</dd></div> : null}
                        </dl>

                        {metadataLoading ? (
                          <p
                            className="table__metadata-message"
                            role="status"
                          >
                            Loading metadata…
                          </p>
                        ) : metadataError ? (
                          <p
                            className="table__details-error"
                            role="alert"
                          >
                            {metadataError}
                          </p>
                        ) : jsonPreview?.payload !== null &&
                          jsonPreview?.payload !== undefined ? (
                          <pre className="table__metadata-json">
                            {JSON.stringify(
                              jsonPreview.payload,
                              null,
                              2,
                            )}
                          </pre>
                        ) : null}
                      </section>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default TaskTable;
