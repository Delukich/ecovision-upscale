import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthProvider.jsx';

const RegisterPage = () => {
  const { register, loading, error, clearError } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ username: '', email: '', password: '', adminCode: '' });
  const [localError, setLocalError] = useState('');
  const displayError = localError || error;

  const handleChange = (event) => {
    setForm((prev) => ({ ...prev, [event.target.name]: event.target.value }));
    setLocalError('');
    clearError();
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!form.username.trim() || !form.email.trim() || !form.password) {
      setLocalError('All fields except the invite code are required.');
      return;
    }
    if (!/^[A-Za-z0-9_-]{3,32}$/.test(form.username.trim())) {
      setLocalError('Username must be 3-32 characters and contain only letters, numbers, underscores, or hyphens.');
      return;
    }
    if (form.password.length < 12) {
      setLocalError('Password must be at least 12 characters.');
      return;
    }
    if (new TextEncoder().encode(form.password).length > 72) {
      setLocalError('Password must be no more than 72 UTF-8 bytes.');
      return;
    }
    try {
      await register(form);
      navigate('/', { replace: true });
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
      <form className="card auth-card" onSubmit={handleSubmit} aria-labelledby="register-title">
        <h1 className="card__title" id="register-title">Create your account</h1>
        <p className="card__subtitle">Register to start upscaling your images.</p>
        <label className="form-field">
          <span>Username</span>
          <input
            name="username"
            value={form.username}
            onChange={handleChange}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck="false"
            maxLength={32}
            required
          />
        </label>
        <label className="form-field">
          <span>Email</span>
          <input
            name="email"
            value={form.email}
            onChange={handleChange}
            autoComplete="email"
            type="email"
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
            autoComplete="new-password"
            minLength={12}
            required
          />
        </label>
        <label className="form-field">
          <span>Admin Invite Code (optional)</span>
          <input
            name="adminCode"
            value={form.adminCode}
            onChange={handleChange}
            autoComplete="off"
          />
        </label>
        {displayError ? <p className="card__error" role="alert">{displayError}</p> : null}
        <button type="submit" className="button" disabled={loading}>
          {loading ? 'Creating account…' : 'Create account'}
        </button>
        <p className="card__hint">
          Already have an account? <Link to="/login">Sign in</Link>
        </p>
      </form>
    </div>
  );
};

export default RegisterPage;
