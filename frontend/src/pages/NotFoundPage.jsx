import { Link } from 'react-router-dom';

const NotFoundPage = () => (
  <div className="auth-page">
    <div className="card auth-card">
      <h1 className="card__title">Page Not Found</h1>
      <p className="card__subtitle">The requested resource does not exist.</p>
      <Link className="button" to="/">
        Back to dashboard
      </Link>
    </div>
  </div>
);

export default NotFoundPage;
