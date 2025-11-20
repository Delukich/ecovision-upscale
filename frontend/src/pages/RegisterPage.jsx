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
    if (!form.username || !form.email || !form.password) {
      setLocalError('All fields except the invite code are required.');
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
      <form className="card auth-card" onSubmit={handleSubmit}>
        <h1 className="card__title">Create Account</h1>
        <p className="card__subtitle">Register to start processing satellite imagery.</p>
        <label className="form-field">
          <span>Username</span>
          <input name="username" value={form.username} onChange={handleChange} autoComplete="username" />
        </label>
        <label className="form-field">
          <span>Email</span>
          <input name="email" value={form.email} onChange={handleChange} autoComplete="email" type="email" />
        </label>
        <label className="form-field">
          <span>Password</span>
          <input
            name="password"
            type="password"
            value={form.password}
            onChange={handleChange}
            autoComplete="new-password"
          />
        </label>
        <label className="form-field">
          <span>Admin Invite Code (optional)</span>
          <input name="adminCode" value={form.adminCode} onChange={handleChange} />
        </label>
        {displayError ? <p className="card__error">{displayError}</p> : null}
        <button type="submit" className="button" disabled={loading}>
          {loading ? 'Creating account...' : 'Register'}
        </button>
        <p className="card__hint">
          Already registered? <Link to="/login">Sign in</Link>
        </p>
      </form>
    </div>
  );
};

export default RegisterPage;
