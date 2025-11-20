# --- Етап 1: Збірка (Build Stage) ---
# 1. Оновлюємо версію Node до 20 (LTS)
FROM node:20-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

FROM nginx:1.25-alpine
COPY --from=builder /app/dist /usr/share/nginx/html
