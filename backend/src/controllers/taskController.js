import { Task } from '../models/Task.js';
import fs from 'fs/promises'; // Додаємо для видалення файлу у разі помилки

// Контролер для створення завдання
export const createTask = async (req, res, analysisQueue) => {
  const { file } = req; // Об'єкт файлу від multer
  const { someParameter } = req.body; // Інші параметри з форми (якщо є)

  try {
    // --- 1. Валідація (Req 1) ---
    if (!file) {
      return res.status(400).send({ message: 'No image file uploaded.' });
    }

    // Перевірка розміру (наприклад, 20MB)
    const maxSize = 20 * 1024 * 1024;
    if (file.size > maxSize) {
      await fs.unlink(file.path); // Видаляємо тимчасовий файл
      return res.status(400).send({ message: `File is too large (max ${maxSize / 1024 / 1024}MB).` });
    }

    // (Додатково) Перевірка типу файлу, якщо потрібно
    const allowedTypes = ['image/jpeg', 'image/png', 'image/tiff']; // Додайте потрібні типи
    if (!allowedTypes.includes(file.mimetype)) {
       await fs.unlink(file.path); // Видаляємо тимчасовий файл
       return res.status(400).send({ message: 'Invalid file type.' });
    }

    console.log('File received:', {
      originalname: file.originalname,
      mimetype: file.mimetype,
      size: file.size,
      path: file.path, // Важливо: шлях, куди multer зберіг файл
    });

    // --- 2. Створення запису в БД (Req 3) ---
    const newTask = await Task.create({
      status: 'QUEUED',
      parameters: {
        originalFilename: file.originalname,
        // Зберігаємо відносний шлях, оскільки контейнер може змінитися
        // 'uploads/' - це папка всередині контейнера
        savedPath: file.path,
        // Додайте інші параметри тут, якщо вони потрібні для аналізу
        // someParameter: someParameter,
      },
    });

    // --- 3. Додавання в чергу ---
    // Передаємо ID завдання та шлях до файлу
    const job = await analysisQueue.add('analyze-image', {
      taskId: newTask.id,
      filePath: file.path, // Передаємо шлях до файлу worker'у
    });

    console.log(`Task ${newTask.id} added to queue with Job ID ${job.id}`);

    // --- 4. Відповідь клієнту ---
    // Повертаємо створене завдання (з ID, статусом 'QUEUED')
    return res.status(202).json(newTask); // 202 Accepted

  } catch (error) {
    console.error('Error creating task:', error);
    // Якщо сталася помилка ПІСЛЯ збереження файлу, але ДО додавання в чергу,
    // спробуємо видалити файл
    if (file && file.path) {
      try {
        await fs.unlink(file.path);
        console.log(`Cleaned up temporary file: ${file.path}`);
      } catch (cleanupError) {
        console.error(`Error cleaning up file ${file.path}:`, cleanupError);
      }
    }
    return res.status(500).send({ message: 'Server error while creating task.' });
  }
};

// Контролер для отримання історії (залишається без змін)
export const getTasks = async (req, res) => {
  try {
    const tasks = await Task.findAll({
      order: [['createdAt', 'DESC']],
    });
    return res.status(200).json(tasks);
  } catch (error) {
    console.error('Error fetching tasks:', error);
    return res.status(500).send({ message: 'Server error while fetching tasks.' });
  }
};