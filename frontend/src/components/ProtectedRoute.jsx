import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthProvider.jsx';

const ProtectedRoute = ({ adminOnly = false }) => {
  const { user, token, profileLoading } = useAuth();
  const location = useLocation();

  if (!token) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (profileLoading) {
    return (
      <div className="auth-page">
        <div className="card auth-card">
          <h1 className="card__title">Loading your workspace…</h1>
          <p className="card__subtitle">Please wait while we sync your profile.</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }
  if (adminOnly && user.role !== 'admin') {
    return <Navigate to="/" replace />;
  }

  return <Outlet />;
};

export default ProtectedRoute;
