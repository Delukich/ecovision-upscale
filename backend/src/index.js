import express from "express";
import cors from "cors";  // додаємо CORS

const app = express();
const PORT = 3000;

// Дозволяємо запити з будь-якого фронтенду
app.use(cors());

// Простий маршрут
app.get("/api/hello", (req, res) => {
  res.send("Hello World from backend!");
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
