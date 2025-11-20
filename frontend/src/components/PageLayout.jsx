import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthProvider.jsx';

const PageLayout = ({ children, queueMetrics }) => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const stats = queueMetrics
    ? [
        { label: 'Waiting', value: queueMetrics.waiting ?? 0 },
        { label: 'Active', value: queueMetrics.active ?? 0 },
        { label: 'Delayed', value: queueMetrics.delayed ?? 0 },
        { label: 'Completed', value: queueMetrics.completed ?? 0 },
        { label: 'Workers', value: queueMetrics.workerCount ?? 0 },
        {
          label: 'Avg Processing',
          value: queueMetrics.averageProcessingMs
            ? queueMetrics.averageProcessingMs > 1000
              ? `${(queueMetrics.averageProcessingMs / 1000).toFixed(1)}s`
              : `${queueMetrics.averageProcessingMs}ms`
            : '—',
        },
      ]
    : [];

  return (
    <div className="layout">
      <header className="app-header">
        <div className="app-header__content">
          <div>
            <p className="app-header__eyebrow">Upscaling Control Center</p>
            <h1 className="app-header__title">WebProject</h1>
          </div>
          <div className="app-header__actions">
            <span className="app-header__user">Signed in as {user?.username}</span>
            <nav className="app-header__nav">
              <Link className={location.pathname === '/' ? 'is-active' : ''} to="/">
                Dashboard
              </Link>
              {user?.role === 'admin' ? (
                <Link className={location.pathname.startsWith('/admin') ? 'is-active' : ''} to="/admin">
                  Admin
                </Link>
              ) : null}
              <button type="button" onClick={handleLogout}>
                Logout
              </button>
            </nav>
          </div>
        </div>
      </header>
      <main className="app-main">
        {stats.length ? (
          <section className="stats-bar">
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
