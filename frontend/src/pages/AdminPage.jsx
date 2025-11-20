import { useCallback, useEffect, useState } from 'react';
import client from '../api/client.js';
import PageLayout from '../components/PageLayout.jsx';
import useTaskStream from '../hooks/useTaskStream.js';
import { useAuth } from '../context/AuthProvider.jsx';

const AdminPage = () => {
  const { user } = useAuth();

  const [overview, setOverview] = useState({
    counts: { waiting: 0, active: 0, delayed: 0, completed: 0, failed: 0 },
    averageProcessingMs: 0,
    workerCount: 0,
    workers: [],
    bullBoardUrl: '/admin/queues',
    scaleDistribution: {},
  });

  const [error, setError] = useState('');

  const fetchOverview = useCallback(async () => {
    try {
      const { data } = await client.get('/admin/overview');
      setOverview((prev) => ({
        ...prev,
        ...data,
        scaleDistribution: data.scaleDistribution || {},
      }));
      setError('');
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to load admin overview.');
    }
  }, []);

  useEffect(() => {
    if (user?.role === 'admin') {
      fetchOverview();
    } else {
      setError('Admin privileges required to view this page.');
    }
  }, [fetchOverview, user]);

  const handleMetricsStream = useCallback((incoming) => {
    setOverview((prev) => ({
      ...prev,
      counts: {
        ...prev.counts,
        waiting: incoming.waiting ?? prev.counts.waiting,
        active: incoming.active ?? prev.counts.active,
        delayed: incoming.delayed ?? prev.counts.delayed,
        completed: incoming.completed ?? prev.counts.completed,
        failed: incoming.failed ?? prev.counts.failed,
      },
      workerCount: incoming.workerCount ?? prev.workerCount,
      averageProcessingMs: incoming.averageProcessingMs ?? prev.averageProcessingMs,
    }));
  }, []);

  useTaskStream({ onQueueMetrics: handleMetricsStream });

  const formatDuration = (ms) => {
    if (!ms) return '—';
    if (ms < 1000) return `${ms} ms`;
    return `${(ms / 1000).toFixed(1)} s`;
  };

  return (
    <PageLayout
      queueMetrics={{
        ...overview.counts,
        workerCount: overview.workerCount,
        averageProcessingMs: overview.averageProcessingMs,
      }}
    >
      <section className="card">
        {/* HEADER */}
        <div className="card__header">
          <h2 className="card__title">Queue & Worker Overview</h2>
          <button
            type="button"
            className="button button--secondary"
            onClick={fetchOverview}
          >
            Refresh
          </button>
        </div>

        {/* ERRORS */}
        {error && <p className="card__error">{error}</p>}

        {/* METRICS TABLE */}
        <div className="metrics-table">
          {[
            ['Waiting', overview.counts.waiting],
            ['Active', overview.counts.active],
            ['Delayed', overview.counts.delayed],
            ['Completed', overview.counts.completed],
            ['Failed', overview.counts.failed],
            ['Online Workers', overview.workerCount],
            ['Avg Processing', formatDuration(overview.averageProcessingMs)],
          ].map(([label, value]) => (
            <div className="metrics-table__row" key={label}>
              <span>{label}</span>
              <span>{value}</span>
            </div>
          ))}
        </div>

        {/* WORKERS */}
        <h3 className="card__title" style={{ marginTop: '20px' }}>
          Active Workers
        </h3>

        {overview.workers.length > 0 ? (
          <ul className="list">
            {overview.workers.map((w) => (
              <li key={w.id}>
                <strong>{w.id}</strong> — {w.status}{' '}
                <span className="hint">
                  (last heartbeat {new Date(w.lastSeenAt).toLocaleTimeString()})
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="card__hint">No worker heartbeats found.</p>
        )}

        <p className="card__hint">
          Open the{' '}
          <a href={overview.bullBoardUrl} target="_blank" rel="noreferrer">
            Bull Board dashboard
          </a>{' '}
          for detailed telemetry.
        </p>

        {/* TASK MIX */}
        <h3 className="card__title" style={{ marginTop: '20px' }}>
          Task Mix
        </h3>

        {Object.keys(overview.scaleDistribution).length ? (
          <ul className="list">
            {Object.entries(overview.scaleDistribution).map(([label, v]) => (
              <li key={label}>
                {label.toUpperCase()} jobs: <strong>{v}</strong>
              </li>
            ))}
          </ul>
        ) : (
          <p className="card__hint">No scale distribution data yet.</p>
        )}
      </section>
    </PageLayout>
  );
};

export default AdminPage;
