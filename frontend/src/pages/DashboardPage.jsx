import { useCallback, useEffect, useState } from 'react';
import client from '../api/client.js';
import PageLayout from '../components/PageLayout.jsx';
import TaskTable from '../components/TaskTable.jsx';
import UploadForm from '../components/UploadForm.jsx';
import useTaskStream from '../hooks/useTaskStream.js';

const DashboardPage = () => {
  const [tasks, setTasks] = useState([]);
  const [queueMetrics, setQueueMetrics] = useState({
    waiting: 0,
    active: 0,
    delayed: 0,
    completed: 0,
    workerCount: 0,
    averageProcessingMs: 0,
  });
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState('');
  const [error, setError] = useState('');
  const [jsonPreview, setJsonPreview] = useState(null);

  const fetchTasks = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data } = await client.get('/tasks');
      setTasks(data);
    } catch (fetchError) {
      setError(fetchError.response?.data?.message || 'Failed to load tasks.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTasks();
  }, [fetchTasks]);

  const handleTaskUpdate = useCallback((task) => {
    setTasks((prev) => {
      const existing = prev.filter((item) => item.id !== task.id);
      const merged = [task, ...existing];
      return merged.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    });
  }, []);

  const handleQueueMetrics = useCallback((metrics) => {
    setQueueMetrics((prev) => ({ ...prev, ...metrics }));
  }, []);

  useTaskStream({ onTaskUpdate: handleTaskUpdate, onQueueMetrics: handleQueueMetrics });

  const handleUpload = useCallback(
    async (formData) => {
      try {
        setError('');
        const { data } = await client.post('/tasks', formData);
        handleTaskUpdate(data.task);
        const minutes = (data.queue.estimatedSeconds / 60).toFixed(1);
        const selectedScale = data.task.scale || data.queue.scale || 2;
        const etaMinutes = data.queue.etaSeconds ? (data.queue.etaSeconds / 60).toFixed(1) : minutes;
        setBanner(`Task #${data.task.id} queued for ×${selectedScale} upscale. ETA ~${etaMinutes} minutes.`);
      } catch (uploadError) {
        const message = uploadError.response?.data?.message || 'Upload failed.';
        throw new Error(message);
      }
    },
    [handleTaskUpdate],
  );

  const handleCancel = useCallback(
    async (taskId) => {
      try {
        setError('');
        await client.delete(`/tasks/${taskId}`);
        await fetchTasks();
      } catch (cancelError) {
        const message = cancelError.response?.data?.message || 'Unable to cancel task.';
        setError(message);
      }
    },
    [fetchTasks],
  );

  const handleRetry = useCallback(
    async (taskId) => {
      try {
        setError('');
        const { data } = await client.post(`/tasks/${taskId}/retry`);
        handleTaskUpdate(data.task);
        const minutes = data.queue?.estimatedSeconds ? (data.queue.estimatedSeconds / 60).toFixed(1) : null;
        if (minutes) {
          const selectedScale = data.task.scale || data.queue?.scale || 2;
          const etaMinutes = data.queue?.etaSeconds ? (data.queue.etaSeconds / 60).toFixed(1) : minutes;
          setBanner(`Task #${data.task.id} re-queued (×${selectedScale}). ETA ~${etaMinutes} minutes.`);
        }
      } catch (retryError) {
        const message = retryError.response?.data?.message || 'Unable to retry task.';
        setError(message);
      }
    },
    [handleTaskUpdate],
  );

  const handleDownload = useCallback(async (task) => {
    try {
      setError('');
      const response = await client.get(`/tasks/${task.id}/download`, { responseType: 'blob' });
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      const suggestedName = task.result?.payload?.resultFile || `result_${task.id}_upscaled.png`;
      link.setAttribute('download', suggestedName);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (downloadError) {
      const message = downloadError.response?.data?.message || 'Download failed.';
      setError(message);
    }
  }, []);

  const handleViewJson = useCallback(async (task) => {
    try {
      setError('');
      const { data } = await client.get(`/tasks/${task.id}/result-json`, {
        headers: { Accept: 'application/json' },
      });
      let payload;
      if (typeof data === 'string') {
        try {
          payload = JSON.parse(data);
        } catch {
          payload = { summary: 'Upscale completed successfully', payload: data };
        }
      } else {
        payload = data;
      }
      setJsonPreview({ taskId: task.id, payload });
    } catch (jsonError) {
      const message = jsonError.response?.data?.message || 'Unable to fetch JSON result.';
      setError(message);
    }
  }, []);

  // Auto-dismiss banner notifications so the UI stays tidy.
  useEffect(() => {
    if (!banner) return undefined;
    const timer = setTimeout(() => setBanner(''), 10000);
    return () => clearTimeout(timer);
  }, [banner]);

  return (
    <PageLayout queueMetrics={queueMetrics}>
      <div className="dashboard-grid">
        <UploadForm onUpload={handleUpload} />
        <section className="card">
          <div className="card__header">
            <h2 className="card__title">Task History</h2>
            <button type="button" className="button button--secondary" onClick={fetchTasks} disabled={loading}>
              Refresh
            </button>
          </div>
          {banner ? <p className="card__hint">{banner}</p> : null}
          {error ? <p className="card__error">{error}</p> : null}
          {loading ? <p className="card__subtitle">Loading tasks...</p> : null}
          {!loading ? (
            <TaskTable
              tasks={tasks}
              onCancel={handleCancel}
              onDownload={handleDownload}
              onRetry={handleRetry}
              onViewJson={handleViewJson}
            />
          ) : null}
        </section>
        {jsonPreview ? (
          <section className="card" aria-live="polite">
            <div className="card__header">
              <h3 className="card__title">Result JSON • Task #{jsonPreview.taskId}</h3>
              <button type="button" className="button button--secondary" onClick={() => setJsonPreview(null)}>
                Close
              </button>
            </div>
            <pre className="card__pre">{JSON.stringify(jsonPreview.payload, null, 2)}</pre>
          </section>
        ) : null}
      </div>
    </PageLayout>
  );
};

export default DashboardPage;
