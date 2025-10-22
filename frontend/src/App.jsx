import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import io from 'socket.io-client';

// Підключаємося до WebSocket сервера (ваш API)
// Переконайтеся, що URL правильний для вашого середовища
const socket = io('http://localhost'); // Nginx перенаправить цей запит на API

function App() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [tasks, setTasks] = useState([]); // Для зберігання списку завдань
  const [error, setError] = useState('');
  const fileInputRef = useRef(null); // Для очищення input type=file

  // --- Завантаження списку завдань при старті ---
  useEffect(() => {
    fetchTasks();

    // Налаштування слухачів WebSocket
    socket.on('connect', () => {
      console.log('WebSocket Connected:', socket.id);
    });

    socket.on('task_progress', (data) => {
      console.log('Task Progress:', data);
      setTasks(prevTasks =>
        prevTasks.map(task =>
          task.id === data.taskId ? { ...task, progress: data.progress, status: 'RUNNING' } : task
        )
      );
    });

    socket.on('task_completed', (data) => {
      console.log('Task Completed:', data);
      // Оновлюємо статус і результат конкретного завдання
      setTasks(prevTasks =>
        prevTasks.map(task =>
          task.id === data.taskId ? { ...task, progress: 100, status: 'COMPLETED', result: data.result } : task
        )
      );
      // Або можна просто перезавантажити весь список
      // fetchTasks();
    });

    socket.on('task_failed', (data) => {
      console.log('Task Failed:', data);
      setTasks(prevTasks =>
        prevTasks.map(task =>
          task.id === data.taskId ? { ...task, status: 'FAILED', errorMessage: data.error } : task
        )
      );
    });

    socket.on('disconnect', () => {
      console.log('WebSocket Disconnected');
    });

    // Очищення слухачів при розмонтуванні компонента
    return () => {
      socket.off('connect');
      socket.off('task_progress');
      socket.off('task_completed');
      socket.off('task_failed');
      socket.off('disconnect');
    };
  }, []); // Пустий масив залежностей означає, що ефект запуститься один раз

  // --- Функція для завантаження списку завдань ---
  const fetchTasks = async () => {
    try {
      const response = await axios.get('/api/tasks'); // Запит на бекенд
      setTasks(response.data);
    } catch (err) {
      console.error('Error fetching tasks:', err);
      setError('Could not fetch task history.');
    }
  };

  // --- Обробник вибору файлу ---
  const handleFileChange = (event) => {
    setSelectedFile(event.target.files[0]);
    setUploadProgress(0); // Скидаємо прогрес при виборі нового файлу
    setError(''); // Скидаємо помилку
  };

  // --- Обробник відправки форми ---
  const handleUpload = async (event) => {
    event.preventDefault(); // Запобігаємо стандартній відправці форми
    if (!selectedFile) {
      setError('Please select a file first.');
      return;
    }

    const formData = new FormData();
    // 'image' - ключ, який очікує multer на бекенді
    formData.append('image', selectedFile);
    // Додайте інші параметри, якщо потрібно
    // formData.append('someParameter', 'value');

    setError('');
    setUploadProgress(0); // Починаємо з 0

    try {
      const response = await axios.post('/api/tasks', formData, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
        // Колбек для відстеження прогресу завантаження файлу на сервер
        onUploadProgress: (progressEvent) => {
          const percentCompleted = Math.round(
            (progressEvent.loaded * 100) / progressEvent.total
          );
          setUploadProgress(percentCompleted);
        },
      });

      console.log('Upload successful:', response.data);
      // Додаємо нове завдання на початок списку
      setTasks(prevTasks => [response.data, ...prevTasks]);
      setSelectedFile(null); // Очищуємо вибраний файл
      setUploadProgress(100); // Показуємо 100% після успішної відповіді
      if(fileInputRef.current) {
        fileInputRef.current.value = ""; // Очищуємо input type=file
      }

    } catch (err) {
      console.error('Upload error:', err);
      const message = err.response?.data?.message || 'Upload failed. Please try again.';
      setError(message);
      setUploadProgress(0); // Скидаємо прогрес при помилці
    }
  };

  return (
    <div style={{ padding: '20px', fontFamily: 'sans-serif' }}>
      <h1>🛰️ EcoVision - Satellite Image Analysis</h1>

      <form onSubmit={handleUpload} style={{ marginBottom: '20px', padding: '15px', border: '1px solid #ccc', borderRadius: '5px' }}>
        <h2>Upload New Image</h2>
        <input
          type="file"
          name="image" // Важливо: ім'я має співпадати з multer
          onChange={handleFileChange}
          ref={fileInputRef}
          accept="image/jpeg, image/png, image/tiff" // Обмежуємо типи файлів на клієнті
          style={{ marginBottom: '10px', display: 'block' }}
        />
        {/* Додайте інші поля форми тут, якщо потрібно */}
        <button type="submit" disabled={!selectedFile || uploadProgress > 0 && uploadProgress < 100}>
          {uploadProgress > 0 && uploadProgress < 100 ? `Uploading (${uploadProgress}%)` : 'Upload & Analyze'}
        </button>
        {uploadProgress > 0 && (
          <div style={{ width: '100%', backgroundColor: '#eee', borderRadius: '3px', marginTop: '10px' }}>
            <div
              style={{
                width: `${uploadProgress}%`,
                height: '5px',
                backgroundColor: 'green',
                borderRadius: '3px',
                transition: 'width 0.1s ease-in-out'
              }}
            ></div>
          </div>
        )}
        {error && <p style={{ color: 'red', marginTop: '10px' }}>{error}</p>}
      </form>

      <h2>Task History</h2>
      <button onClick={fetchTasks} style={{marginBottom: '10px'}}>Refresh History</button>
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {tasks.map((task) => (
          <li key={task.id} style={{ border: '1px solid #eee', marginBottom: '10px', padding: '10px', borderRadius: '5px' }}>
            <p><strong>Task ID:</strong> {task.id}</p>
            <p><strong>Status:</strong> {task.status}</p>
            {(task.status === 'RUNNING' || task.status === 'COMPLETED') && (
              <p><strong>Progress:</strong> {task.progress}%</p>
            )}
            {task.parameters?.originalFilename && (
              <p><strong>File:</strong> {task.parameters.originalFilename}</p>
            )}
            {task.status === 'COMPLETED' && task.result && (
              <div>
                <strong>Result:</strong>
                <pre style={{backgroundColor: '#f5f5f5', padding: '5px'}}>{JSON.stringify(task.result, null, 2)}</pre>
              </div>
            )}
            {task.status === 'FAILED' && task.errorMessage && (
              <p style={{ color: 'red' }}><strong>Error:</strong> {task.errorMessage}</p>
            )}
            <p><small>Created: {new Date(task.createdAt).toLocaleString()}</small></p>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default App;