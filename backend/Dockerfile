# Backend Runtime Image
FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./

RUN apk add --no-cache python3 make g++ docker-cli docker-cli-compose vips-dev libc6-compat \
  && npm ci --omit=dev

COPY . .

RUN mkdir -p /app/uploads /app/uploads/results
RUN chown -R node:node /app

USER node

EXPOSE 8080

CMD ["npm", "run", "start:api"]
