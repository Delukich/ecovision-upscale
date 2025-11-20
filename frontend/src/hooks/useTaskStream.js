import { useEffect } from 'react';
import { io } from 'socket.io-client';
import { useAuth } from '../context/AuthProvider.jsx';

const useTaskStream = ({ onTaskUpdate, onQueueMetrics }) => {
  const { token } = useAuth();

  useEffect(() => {
    if (!token) return undefined;

    const socket = io('/', {
      path: '/socket.io',
      transports: ['websocket'],
      auth: {
        token,
      },
      reconnectionAttempts: 5,
    });

    if (onTaskUpdate) {
      socket.on('task:update', onTaskUpdate);
    }
    if (onQueueMetrics) {
      socket.on('queue:metrics', onQueueMetrics);
    }

    socket.on('connect_error', (err) => {
      console.error('Socket connection failed:', err.message);
      if (err?.message?.toLowerCase().includes('token') || err?.message?.toLowerCase().includes('session')) {
        window.dispatchEvent(new CustomEvent('ev:unauthorized'));
      }
    });

    return () => {
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [token, onTaskUpdate, onQueueMetrics]);
};

export default useTaskStream;
