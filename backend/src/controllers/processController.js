export const processImage = async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "No image uploaded" });
  }

  console.log("📸 File received:", req.file.path);

  // Імітація обробки (3 секунди)
  await new Promise((resolve) => setTimeout(resolve, 3000));

  // Повертаємо результат
  res.json({
    message: "Image processed successfully",
    filename: req.file.filename,
    url: `http://localhost:5000/uploads/${req.file.filename}`,
  });
};
