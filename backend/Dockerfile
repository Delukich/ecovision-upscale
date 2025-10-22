# 1. Оновлюємо версію Node до 20 (LTS)
FROM node:20-alpine

WORKDIR /app

COPY package.json ./

# 2. Очищуємо кеш і встановлюємо
RUN npm cache clean --force && \
    npm install

# Тепер копіюємо решту коду
COPY . .

# Створюємо папку для завантажень
RUN mkdir -p /app/uploads

# Порт, який слухає наш Express-сервер
EXPOSE 8080