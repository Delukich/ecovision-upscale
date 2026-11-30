import axios from 'axios';

const TOKEN_STORAGE_KEY = 'ev-token';

const getStoredToken = () => {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
};

export const API_BASE_URL = import.meta.env?.VITE_API_BASE_URL || '/api';

const client = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000,
});

const bootstrapToken = getStoredToken();
if (bootstrapToken) {
  client.defaults.headers.common.Authorization = `Bearer ${bootstrapToken}`;
}

client.interceptors.request.use(
  (config) => {
    const token = getStoredToken();
    if (token) {
      config.headers = config.headers ?? {};
      config.headers.Authorization = `Bearer ${token}`;
    } else if (config.headers?.Authorization) {
      delete config.headers.Authorization;
    }
    return config;
  },
  (error) => Promise.reject(error),
);

client.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401 && typeof window !== 'undefined') {
      window.localStorage.removeItem('ev-token');
      window.localStorage.removeItem('ev-user');
      window.dispatchEvent(new CustomEvent('ev:unauthorized'));
    }
    return Promise.reject(error);
  },
);

export default client;
