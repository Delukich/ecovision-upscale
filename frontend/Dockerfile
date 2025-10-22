# --- Етап 1: Збірка (Build Stage) ---
# 1. Оновлюємо версію Node до 20 (LTS)
FROM node:20-alpine AS builder

WORKDIR /app

COPY package.json ./

# 2. Очищуємо кеш і встановлюємо
RUN npm cache clean --force && \
    npm install

# Копіюємо решту коду
COPY . .

# Збираємо production-білд
RUN npm run build

# --- Етап 2: Обслуговування (Serve Stage) ---
FROM nginx:1.25-alpine
COPY --from=builder /app/dist /usr/share/nginx/html