import { Router } from 'express';
import multer from 'multer';
import { createTask, getTasks } from '../controllers/taskController.js';

const upload = multer({ dest: 'uploads/', /* ... limits ... */ });

export const createTaskRoutes = (analysisQueue) => {
  const router = Router();
  console.log("🛠️ Task routes initialized"); // Add this log

  // Handles GET /api/tasks
  router.get('/', (req, res, next) => { // Add logging here
      console.log(`➡️ Received GET ${req.originalUrl}`);
      next(); // Pass control to the actual handler
  }, getTasks);

  // Handles POST /api/tasks
  router.post('/', upload.single('image'), (req, res, next) => { // Add logging here
      console.log(`➡️ Received POST ${req.originalUrl} (File: ${req.file ? req.file.originalname : 'No file'})`);
      next(); // Pass control to the actual handler
  }, (req, res) => {
      createTask(req, res, analysisQueue);
  });

  return router;
};