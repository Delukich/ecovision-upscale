import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthProvider.jsx';

const LoginPage = () => {
  const { login, error, clearError, loading } = useAuth();
  const navigate = useNavigate();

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
    if (!form.username || !form.password) {
      setLocalError('Username and password are required.');
      return;
    }
    try {
      await login(form);
      navigate('/', { replace: true });
    } catch (submitError) {
      setLocalError(submitError.message);
    }
  };

  return (
    <div className="auth-page">
      <form className="card auth-card" onSubmit={handleSubmit}>
        <h1 className="card__title">Welcome Back</h1>
        <p className="card__subtitle">Sign in to manage your analysis tasks.</p>
        <label className="form-field">
          <span>Username</span>
          <input name="username" value={form.username} onChange={handleChange} autoComplete="username" />
        </label>
        <label className="form-field">
          <span>Password</span>
          <input
            name="password"
            type="password"
            value={form.password}
            onChange={handleChange}
            autoComplete="current-password"
          />
        </label>
        {displayError ? <p className="card__error">{displayError}</p> : null}
        <button type="submit" className="button" disabled={loading}>
          {loading ? 'Signing in...' : 'Sign In'}
        </button>
        <p className="card__hint">
          Need an account? <Link to="/register">Register</Link>
        </p>
      </form>
    </div>
  );
};

export default LoginPage;
