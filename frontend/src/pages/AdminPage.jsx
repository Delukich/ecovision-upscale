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

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchOverview = useCallback(async () => {
    setLoading(true);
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
    } finally {
      setLoading(false);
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

  const connectionStatus = useTaskStream({ onQueueMetrics: handleMetricsStream, onConnect: fetchOverview });

  const formatDuration = (ms) => {
    if (!Number.isFinite(ms) || ms <= 0) return '—';
    if (ms < 1000) return `${Math.round(ms)} ms`;
    return `${(ms / 1000).toFixed(1)} s`;
  };
  const formatHeartbeat = (value) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? 'Time unavailable'
      : new Intl.DateTimeFormat('en-US', { timeStyle: 'medium' }).format(date);
  };

  const bullBoardUrl =
    typeof overview.bullBoardUrl === 'string' &&
    overview.bullBoardUrl.startsWith('/') &&
    !overview.bullBoardUrl.startsWith('//')
      ? overview.bullBoardUrl.startsWith('/api/')
        ? overview.bullBoardUrl
        : `/api${overview.bullBoardUrl}`
      : '/api/admin/queues';

  return (
    <PageLayout
      queueMetrics={{
        ...overview.counts,
        workerCount: overview.workerCount,
        averageProcessingMs: overview.averageProcessingMs,
      }}
    >
      <section className="card">
        <div className="card__header">
          <h2 className="card__title">Queue & Worker Overview</h2>
          <button
            type="button"
            className="button button--secondary"
            onClick={fetchOverview}
            disabled={loading}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        {connectionStatus !== 'connected' ? (
          <p className="live-status" role="status">
            {connectionStatus === 'connecting'
              ? 'Connecting to live updates…'
              : 'Live updates are reconnecting. Refresh to check the latest metrics.'}
          </p>
        ) : null}
        {error && <p className="card__error" role="alert">{error}</p>}
        {loading && !overview.workers.length ? (
          <p className="card__subtitle" role="status">Loading queue and worker metrics…</p>
        ) : null}
        <div className="metrics-table">
          {[
            ['Waiting', overview.counts.waiting],
            ['Active', overview.counts.active],
            ['Delayed', overview.counts.delayed],
            ['Completed', overview.counts.completed],
            ['Failed', overview.counts.failed],
            ['Workers online', overview.workerCount],
            ['Avg. processing', formatDuration(overview.averageProcessingMs)],
          ].map(([label, value]) => (
            <div className="metrics-table__row" key={label}>
              <span>{label}</span>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        <h3 className="section-title">Active workers</h3>

        {overview.workers.length > 0 ? (
          <ul className="list">
            {overview.workers.map((w) => (
              <li key={w.id}>
                <strong>{w.id}</strong>
                {' — '}
                <span>
                  {typeof w.status === 'string'
                    ? w.status.replace(/\b\w/g, (letter) => letter.toUpperCase())
                    : 'Unknown'}
                </span>
                {w.lastSeenAt ? (
                  <span className="hint">
                    {' · Last heartbeat '}
                    {formatHeartbeat(w.lastSeenAt)}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="card__hint">No active worker heartbeats yet.</p>
        )}

        <p className="card__hint">
          Open the{' '}
          <a href={bullBoardUrl} target="_blank" rel="noopener noreferrer">
            Bull Board queue dashboard
          </a>{' '}
          in a new tab for detailed queue telemetry.
        </p>

        <h3 className="section-title">Task mix by scale</h3>

        {Object.keys(overview.scaleDistribution).length ? (
          <ul className="list">
            {Object.entries(overview.scaleDistribution).map(([label, v]) => (
              <li key={label}>
                {label.match(/^x\d+$/i) ? `×${label.slice(1)}` : label} scale{' '}
                <strong>{new Intl.NumberFormat('en-US').format(v)}</strong>
              </li>
            ))}
          </ul>
        ) : (
          <p className="card__hint">No completed tasks are available for scale statistics yet.</p>
        )}
      </section>
    </PageLayout>
  );
};

export default AdminPage;
