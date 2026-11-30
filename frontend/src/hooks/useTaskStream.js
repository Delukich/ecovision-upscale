import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { API_BASE_URL } from '../api/client.js';
import { useAuth } from '../context/AuthProvider.jsx';

const useTaskStream = ({ onTaskUpdate, onQueueMetrics, onConnect }) => {
  const { token } = useAuth();
  const [connectionStatus, setConnectionStatus] = useState('connecting');

  useEffect(() => {
    if (!token) {
      setConnectionStatus('disconnected');
      return undefined;
    }

    const socketOrigin = new URL(API_BASE_URL, window.location.origin).origin;
    const socket = io(socketOrigin, {
      path: '/socket.io',
      auth: {
        token,
      },
    });

    setConnectionStatus('connecting');
    if (onTaskUpdate) {
      socket.on('task:update', onTaskUpdate);
    }
    if (onQueueMetrics) {
      socket.on('queue:metrics', onQueueMetrics);
    }
    if (onConnect) {
      socket.on('connect', () => {
        setConnectionStatus('connected');
        onConnect();
      });
    } else {
      socket.on('connect', () => setConnectionStatus('connected'));
    }

    socket.on('connect_error', (err) => {
      setConnectionStatus('reconnecting');
      const message = err?.message?.toLowerCase() || '';
      if (message.includes('token') || message.includes('session') || message.includes('expired')) {
        window.dispatchEvent(new CustomEvent('ev:unauthorized'));
      }
    });
    socket.on('disconnect', () => setConnectionStatus('reconnecting'));

    return () => {
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [token, onTaskUpdate, onQueueMetrics, onConnect]);

  return connectionStatus;
};

export default useTaskStream;
