# Use the lightweight Nginx image.
FROM nginx:1.28-alpine

# Remove the default server configuration.
RUN rm /etc/nginx/conf.d/default.conf

# Install the project reverse-proxy configuration.
COPY nginx.conf /etc/nginx/conf.d/
