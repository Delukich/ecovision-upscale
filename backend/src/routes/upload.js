import express from "express";
import multer from "multer";
import { processImage } from "../controllers/processController.js";

const router = express.Router();

// Налаштовуємо зберігання файлів
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, "uploads/"),
  filename: (req, file, cb) => cb(null, Date.now() + "-" + file.originalname),
});

const upload = multer({ storage });

// POST /api/upload — завантаження зображення
router.post("/upload", upload.single("image"), processImage);

export default router;
