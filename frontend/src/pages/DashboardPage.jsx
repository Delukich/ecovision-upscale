import { useCallback, useEffect, useRef, useState } from "react";
import client from "../api/client.js";
import PageLayout from "../components/PageLayout.jsx";
import TaskTable from "../components/TaskTable.jsx";
import UploadForm from "../components/UploadForm.jsx";
import useTaskStream from "../hooks/useTaskStream.js";

const DashboardPage = () => {
  const [tasks, setTasks] = useState([]);
  const [queueMetrics, setQueueMetrics] = useState({
    waiting: 0,
    active: 0,
    delayed: 0,
    completed: 0,
    failed: 0,
    workerCount: 0,
    averageProcessingMs: 0,
  });
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState("");
  const [error, setError] = useState("");
  const [jsonPreview, setJsonPreview] = useState(null);
  const [metadataLoading, setMetadataLoading] = useState(false);
  const [metadataError, setMetadataError] = useState("");
  const [pendingTaskIds, setPendingTaskIds] = useState(() => new Set());
  const [downloadingTaskIds, setDownloadingTaskIds] = useState(() => new Set());
  const metadataRequestId = useRef(0);
  const activeDownloadIds = useRef(new Set());

  const fetchTasks = useCallback(async ({ showLoading = true } = {}) => {
    if (showLoading) setLoading(true);
    setError("");
    try {
      const { data } = await client.get("/tasks");
      setTasks((previous) => {
        const previousById = new Map(previous.map((task) => [task.id, task]));
        return data
          .map((task) => {
            const cached = previousById.get(task.id);
            return cached &&
              new Date(cached.updatedAt) > new Date(task.updatedAt)
              ? cached
              : task;
          })
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      });
    } catch (fetchError) {
      setError(fetchError.response?.data?.message || "Failed to load tasks.");
    } finally {
      if (showLoading) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTasks();
  }, [fetchTasks]);

  const handleTaskUpdate = useCallback((task) => {
    setTasks((prev) => {
      const existingTask = prev.find((item) => item.id === task.id);
      if (
        existingTask &&
        new Date(existingTask.updatedAt) > new Date(task.updatedAt)
      ) {
        return prev;
      }
      const existing = prev.filter((item) => item.id !== task.id);
      const merged = [task, ...existing];
      return merged.sort(
        (a, b) => new Date(b.createdAt) - new Date(a.createdAt),
      );
    });
  }, []);

  const handleQueueMetrics = useCallback((metrics) => {
    setQueueMetrics((prev) => ({ ...prev, ...metrics }));
  }, []);

  const refreshTasksFromStream = useCallback(
    () => fetchTasks({ showLoading: false }),
    [fetchTasks],
  );
  const connectionStatus = useTaskStream({
    onTaskUpdate: handleTaskUpdate,
    onQueueMetrics: handleQueueMetrics,
    onConnect: refreshTasksFromStream,
  });

  const handleUpload = useCallback(
    async (formData) => {
      try {
        setError("");
        const { data } = await client.post("/tasks", formData);
        handleTaskUpdate(data.task);
        const minutes = (data.queue.estimatedSeconds / 60).toFixed(1);
        const selectedScale = data.task.scale || data.queue.scale || 2;
        const etaMinutes = data.queue.etaSeconds
          ? (data.queue.etaSeconds / 60).toFixed(1)
          : minutes;
        setBanner(
          `Task #${data.task.id} queued for ×${selectedScale} upscale. ETA ~${etaMinutes} minutes.`,
        );
      } catch (uploadError) {
        const message = uploadError.response?.data?.message || "Upload failed.";
        throw new Error(message);
      }
    },
    [handleTaskUpdate],
  );

  const handleCancel = useCallback(
    async (taskId) => {
      setPendingTaskIds((previous) => new Set(previous).add(taskId));
      try {
        setError("");
        await client.delete(`/tasks/${taskId}`);
        setBanner(`Task #${taskId} was canceled.`);
        await fetchTasks({ showLoading: false });
      } catch (cancelError) {
        const message =
          cancelError.response?.data?.message || "Unable to cancel task.";
        setError(message);
      } finally {
        setPendingTaskIds((previous) => {
          const next = new Set(previous);
          next.delete(taskId);
          return next;
        });
      }
    },
    [fetchTasks],
  );

  const handleRetry = useCallback(
    async (taskId) => {
      setPendingTaskIds((previous) => new Set(previous).add(taskId));
      try {
        setError("");
        const { data } = await client.post(`/tasks/${taskId}/retry`);
        handleTaskUpdate(data.task);
        const minutes = data.queue?.estimatedSeconds
          ? (data.queue.estimatedSeconds / 60).toFixed(1)
          : null;
        if (minutes) {
          const selectedScale = data.task.scale || data.queue?.scale || 2;
          const etaMinutes = data.queue?.etaSeconds
            ? (data.queue.etaSeconds / 60).toFixed(1)
            : minutes;
          setBanner(
            `Task #${data.task.id} re-queued (×${selectedScale}). ETA ~${etaMinutes} minutes.`,
          );
        }
      } catch (retryError) {
        const message =
          retryError.response?.data?.message || "Unable to retry task.";
        setError(message);
      } finally {
        setPendingTaskIds((previous) => {
          const next = new Set(previous);
          next.delete(taskId);
          return next;
        });
      }
    },
    [handleTaskUpdate],
  );

  const handleDownload = useCallback(async (task) => {
    if (!task?.id || activeDownloadIds.current.has(task.id)) return;
    activeDownloadIds.current.add(task.id);
    setPendingTaskIds((previous) => new Set(previous).add(task.id));
    setDownloadingTaskIds((previous) => new Set(previous).add(task.id));
    try {
      setError("");
      const response = await client.get(`/tasks/${task.id}/download`, {
        responseType: "blob",
      });
      const url = window.URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      const fallbackName =
        task.result?.payload?.resultFile || `result_${task.id}_upscaled.png`;
      let suggestedName = fallbackName;
      const disposition = response.headers["content-disposition"] || "";
      const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      const quotedName = disposition.match(/filename="?([^";]+)"?/i)?.[1];
      if (encodedName) {
        try {
          suggestedName = decodeURIComponent(encodedName);
        } catch {
          suggestedName = fallbackName;
        }
      } else if (quotedName) {
        suggestedName = quotedName;
      }
      link.setAttribute("download", suggestedName);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
    } catch (downloadError) {
      let message = "Download failed.";
      const responseBody = downloadError.response?.data;
      if (responseBody instanceof Blob) {
        try {
          message = JSON.parse(await responseBody.text()).message || message;
        } catch {
          // Use the fallback when the response is not a JSON error.
        }
      } else {
        message = responseBody?.message || message;
      }
      setError(message);
    } finally {
      setPendingTaskIds((previous) => {
        const next = new Set(previous);
        next.delete(task.id);
        return next;
      });
      setDownloadingTaskIds((previous) => {
        const next = new Set(previous);
        next.delete(task.id);
        return next;
      });
      activeDownloadIds.current.delete(task.id);
    }
  }, []);

  const handleViewJson = useCallback(
    async (task) => {
      // Close the currently opened metadata if the same task is clicked.
      if (jsonPreview?.taskId === task.id) {
        metadataRequestId.current += 1;
        setJsonPreview(null);
        setMetadataLoading(false);
        setMetadataError("");
        return;
      }

      const requestId = ++metadataRequestId.current;
      setJsonPreview({ taskId: task.id, payload: null });
      setMetadataLoading(true);
      setMetadataError("");
      setError("");

      try {
        const { data } = await client.get(`/tasks/${task.id}/result-json`, {
          headers: { Accept: "application/json" },
        });

        let payload;

        if (typeof data === "string") {
          try {
            payload = JSON.parse(data);
          } catch {
            payload = {
              summary: "Upscale completed successfully",
              payload: data,
            };
          }
        } else {
          payload = data;
        }

        if (requestId === metadataRequestId.current) {
          setJsonPreview({ taskId: task.id, payload });
        }
      } catch (jsonError) {
        if (requestId === metadataRequestId.current) {
          setMetadataError(
            jsonError.response?.data?.message || "Unable to fetch result metadata.",
          );
        }
      } finally {
        if (requestId === metadataRequestId.current) setMetadataLoading(false);
      }
    },
    [jsonPreview],
  );

  // Auto-dismiss banner notifications so the UI stays tidy.
  useEffect(() => {
    if (!banner) return undefined;
    const timer = setTimeout(() => setBanner(""), 10000);
    return () => clearTimeout(timer);
  }, [banner]);

  return (
    <PageLayout queueMetrics={queueMetrics}>
      <div className="dashboard-grid">
        <UploadForm onUpload={handleUpload} />
        <section className="card">
          <div className="card__header">
            <h2 className="card__title">Task History</h2>
            <button
              type="button"
              className="button button--secondary"
              onClick={fetchTasks}
              disabled={loading}
            >
              Refresh
            </button>
          </div>
          {connectionStatus !== "connected" ? (
            <p className="live-status" role="status">
              {connectionStatus === "connecting"
                ? "Connecting to live updates…"
                : "Live updates are reconnecting. Use Refresh to check the latest task status."}
            </p>
          ) : null}
          {banner ? (
            <p className="card__success" role="status">
              {banner}
            </p>
          ) : null}
          {error ? (
            <p className="card__error" role="alert">
              {error}
            </p>
          ) : null}
          {loading ? (
            <p className="card__subtitle" role="status">
              Loading tasks…
            </p>
          ) : null}
          {!loading ? (
            <TaskTable
              tasks={tasks}
              pendingTaskIds={pendingTaskIds}
              downloadingTaskIds={downloadingTaskIds}
              onCancel={handleCancel}
              onDownload={handleDownload}
              onRetry={handleRetry}
              onViewJson={handleViewJson}
              jsonPreview={jsonPreview}
              metadataLoading={metadataLoading}
              metadataError={metadataError}
            />
          ) : null}
        </section>
      </div>
    </PageLayout>
  );
};

export default DashboardPage;
