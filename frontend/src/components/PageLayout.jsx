import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthProvider.jsx';

const PageLayout = ({ children, queueMetrics }) => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [loggingOut, setLoggingOut] = useState(false);

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  const averageProcessingMs = queueMetrics?.averageProcessingMs;
  const averageProcessing = Number.isFinite(averageProcessingMs) && averageProcessingMs > 0
    ? averageProcessingMs < 1000
      ? `${Math.round(averageProcessingMs)} ms`
      : `${(averageProcessingMs / 1000).toFixed(1)} s`
    : '—';
  const stats = queueMetrics
    ? [
        { label: 'Waiting', value: queueMetrics.waiting ?? 0 },
        { label: 'Active', value: queueMetrics.active ?? 0 },
        { label: 'Delayed', value: queueMetrics.delayed ?? 0 },
        { label: 'Completed', value: queueMetrics.completed ?? 0 },
        { label: 'Failed', value: queueMetrics.failed ?? 0 },
        { label: 'Workers online', value: queueMetrics.workerCount ?? 0 },
        { label: 'Avg. processing', value: averageProcessing },
      ]
    : [];

  return (
    <div className="layout">
      <header className="app-header">
        <div className="app-header__content">
          <div>
            <p className="app-header__eyebrow">Image upscaling workspace</p>
            <h1 className="app-header__title">EcoVision Upscale</h1>
          </div>
          <div className="app-header__actions">
            <span className="app-header__user">
              Signed in as <strong>{user?.username || 'Account'}</strong>
            </span>
            <nav className="app-header__nav" aria-label="Primary navigation">
              <Link
                className={location.pathname === '/' ? 'is-active' : ''}
                aria-current={location.pathname === '/' ? 'page' : undefined}
                to="/"
              >
                Overview
              </Link>
              {user?.role === 'admin' ? (
                <Link
                  className={location.pathname.startsWith('/admin') ? 'is-active' : ''}
                  aria-current={location.pathname.startsWith('/admin') ? 'page' : undefined}
                  to="/admin"
                >
                  Admin
                </Link>
              ) : null}
              <button type="button" onClick={handleLogout} disabled={loggingOut}>
                {loggingOut ? 'Signing out…' : 'Sign out'}
              </button>
            </nav>
          </div>
        </div>
      </header>
      <main className="app-main">
        {stats.length ? (
          <section className="stats-bar" aria-label="Queue metrics">
            {stats.map(({ label, value }) => (
              <div key={label} className="stats-card">
                <span className="stats-card__label">{label}</span>
                <span className="stats-card__value">{value}</span>
              </div>
            ))}
          </section>
        ) : null}
        {children}
      </main>
    </div>
  );
};

export default PageLayout;
