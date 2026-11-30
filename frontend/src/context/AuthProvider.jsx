import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import client from '../api/client.js';

const TOKEN_STORAGE_KEY = 'ev-token';
const USER_STORAGE_KEY = 'ev-user';

const readStoredUser = () => {
  const raw = localStorage.getItem(USER_STORAGE_KEY);
  if (!raw) return null;

  try {
    const user = JSON.parse(raw);
    return user && typeof user === 'object' ? user : null;
  } catch {
    localStorage.removeItem(USER_STORAGE_KEY);
    return null;
  }
};

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_STORAGE_KEY));
  const [user, setUser] = useState(readStoredUser);
  const [loading, setLoading] = useState(false);
  const [profileLoading, setProfileLoading] = useState(() => Boolean(token));
  const [error, setError] = useState(null);

  useEffect(() => {
    if (token) {
      client.defaults.headers.common.Authorization = `Bearer ${token}`;
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      delete client.defaults.headers.common.Authorization;
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  }, [token]);

  useEffect(() => {
    if (user) {
      localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(USER_STORAGE_KEY);
    }
  }, [user]);

  // Listen for global unauthorized events so stale tokens are cleared everywhere.
  useEffect(() => {
    const handler = () => {
      setToken(null);
      setUser(null);
      setProfileLoading(false);
    };
    window.addEventListener('ev:unauthorized', handler);
    return () => window.removeEventListener('ev:unauthorized', handler);
  }, []);

  // Refresh the user profile from the API whenever the token becomes available.
  const refreshProfile = useCallback(async () => {
    if (!token) {
      setProfileLoading(false);
      return null;
    }
    setProfileLoading(true);
    try {
      const { data } = await client.get('/profile');
      setUser(data);
      return data;
    } catch (profileError) {
      console.warn('Failed to refresh profile:', profileError.response?.status || profileError.message);
      if (profileError.response?.status === 401) {
        setUser(null);
        setToken(null);
      }
      return null;
    } finally {
      setProfileLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (token) {
      refreshProfile();
    } else if (!token) {
      setProfileLoading(false);
    }
  }, [token, refreshProfile]);

  const login = useCallback(async ({ username, password }) => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await client.post('/auth/login', { username, password });
      setToken(data.token);
      setUser(data.user);
      setProfileLoading(false);
      return data.user;
    } catch (loginError) {
      const message = loginError.response?.data?.message || 'Unable to login.';
      setError(message);
      throw new Error(message);
    } finally {
      setLoading(false);
    }
  }, []);

  const register = useCallback(async ({ username, email, password, adminCode }) => {
    setLoading(true);
    setError(null);
    try {
      const payload = { username, email, password };
      if (adminCode) payload.adminCode = adminCode;
      const { data } = await client.post('/auth/register', payload);
      setToken(data.token);
      setUser(data.user);
      setProfileLoading(false);
      return data.user;
    } catch (registerError) {
      const message = registerError.response?.data?.message || 'Registration failed.';
      setError(message);
      throw new Error(message);
    } finally {
      setLoading(false);
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await client.post('/auth/logout');
    } catch (logoutError) {
      console.warn(
        'Logout request failed, clearing client state anyway:',
        logoutError.response?.status || logoutError.message,
      );
    } finally {
      setToken(null);
      setUser(null);
      setProfileLoading(false);
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  const value = useMemo(
    () => ({
      token,
      user,
      loading,
      error,
      login,
      register,
      logout,
      refreshProfile,
      profileLoading,
      clearError,
    }),
    [token, user, loading, error, login, register, logout, refreshProfile, profileLoading, clearError],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
};
