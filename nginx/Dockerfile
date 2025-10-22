# Беремо легкий Nginx
FROM nginx:1.25-alpine

# Видаляємо стандартний конфіг
RUN rm /etc/nginx/conf.d/default.conf

# Копіюємо наш власний
COPY nginx.conf /etc/nginx/conf.d/