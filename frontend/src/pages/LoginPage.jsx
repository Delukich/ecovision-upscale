import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthProvider.jsx';

const LoginPage = () => {
  const { login, error, clearError, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [form, setForm] = useState({ username: '', password: '' });
  const [localError, setLocalError] = useState('');
  const displayError = localError || error;

  const handleChange = (event) => {
    setForm((prev) => ({ ...prev, [event.target.name]: event.target.value }));
    setLocalError('');
    clearError();
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!form.username.trim() || !form.password) {
      setLocalError('Username and password are required.');
      return;
    }
    try {
      await login(form);
      const requestedPath = location.state?.from;
      const returnTo =
        requestedPath &&
        typeof requestedPath.pathname === 'string' &&
        requestedPath.pathname.startsWith('/') &&
        !requestedPath.pathname.startsWith('//')
          ? {
              pathname: requestedPath.pathname,
              search: requestedPath.search || '',
              hash: requestedPath.hash || '',
            }
          : '/';
      navigate(returnTo, { replace: true });
    } catch (submitError) {
      setLocalError(submitError.message);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-brand" aria-label="EcoVision Upscale">
        <p className="auth-brand__name">EcoVision Upscale</p>
        <p className="auth-brand__tagline">Image upscaling workspace</p>
      </div>
      <form className="card auth-card" onSubmit={handleSubmit} aria-labelledby="login-title">
        <h1 className="card__title" id="login-title">Welcome back</h1>
        <p className="card__subtitle">Sign in to manage your image-processing tasks.</p>
        <label className="form-field">
          <span>Username</span>
          <input
            name="username"
            value={form.username}
            onChange={handleChange}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck="false"
            required
          />
        </label>
        <label className="form-field">
          <span>Password</span>
          <input
            name="password"
            type="password"
            value={form.password}
            onChange={handleChange}
            autoComplete="current-password"
            required
          />
        </label>
        {displayError ? <p className="card__error" role="alert">{displayError}</p> : null}
        <button type="submit" className="button" disabled={loading}>
          {loading ? 'Signing in…' : 'Sign in'}
        </button>
        <p className="card__hint">
          New to EcoVision? <Link to="/register">Create an account</Link>
        </p>
      </form>
    </div>
  );
};

export default LoginPage;
