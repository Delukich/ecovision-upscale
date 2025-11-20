# EcoVision Upscale

Distributed image-upscaling platform (×2 / ×4) with queues, autoscaling workers, Nginx load balancing and WebSocket-driven progress updates. Users upload large satellite photos (PNG/JPEG up to ~8K), monitor multi-stage enhancement jobs in real time, cancel/retry tasks, and download the upscaled image artifact once processing completes.

## Features

- **Heavy-compute image pipeline** – Sharp-based decoder → resize → sharpen → denoise → enhancement → iterative refinement → artifact save, configurable for ×2 or ×4 scale.
- **Task governance** – Enforced limits for size (5 MB), resolution (~20 MP / 4K), estimated time (~20 min) plus per-user active/history caps.
- **Real-time visibility** – BullMQ + Socket.IO broadcast queue position, stage-by-stage progress, and worker metrics to the React dashboard & admin panel.
- **Distribution-ready** – Two Express API replicas behind Nginx, shared Postgres/Redis, BullMQ workers with autoscaler, shared `uploads_data` volume for artifacts.
- **Admin tooling** – Bull Board link, queue stats, worker heartbeats, and task mix by upscale factor.

## Prerequisites

- Windows 10/11 with WSL 2.
- Docker Desktop (latest stable).
- WSL integration between Docker Desktop and the Ubuntu distro used for development.

Follow the step-by-step guide in `docs/WSL_Docker_Setup.md` if Docker commands fail from your WSL terminal (e.g., `node:20-alpine` TLS handshake timeouts or “The command 'docker' could not be found in this WSL 2 distro.”).

## Run the stack (Docker)

```bash
./scripts/docker-compose-retry.sh up --build
```

- The wrapper retries transient network/TLS issues automatically.
- Export `DOCKER_RETRY_ATTEMPTS=5` (or similar) before running if you need more attempts.
- Use `Ctrl+C` to stop the stack and `docker compose down` to clean up containers when finished.
- For a clean rebuild after backend changes, run `docker compose down -v && ./scripts/docker-compose-retry.sh up --build`.
- The stack exposes Nginx on http://localhost (terminating HTTPS is left as an exercise—see `nginx/nginx.conf` for where to add certs).

## Running services without Docker

You can also run components locally:

1. Start Postgres + Redis (or point to managed instances) and export `DATABASE_URL` / `REDIS_URL`. Ensure the shared uploads directory is accessible to API + workers.
2. `cd backend && npm install` then `npm run dev` for the API.
3. In another terminal `cd backend && npm run start:worker` (or multiple terminals/hosts). Provide `UPLOAD_DIR`/`RESULTS_DIR` env vars that mount the same storage.
4. Optional: `npm run start:autoscaler` to keep worker replicas in sync with queue depth.
5. `cd frontend && npm install && npm run dev` for the Vite UI (set `VITE_API_BASE_URL` to your API).

Each extra worker just needs connectivity to Redis/Postgres plus shared access to `/app/uploads` (the raw uploads + upscaled artifacts). The autoscaler shell script in `backend/src/worker/autoscaler.js` scales the `worker` service when running under Docker Compose, but you can also start remote workers manually with `node src/worker/worker.js`.

## Using the app

1. Register/login at `/register` or `/login`.
2. Upload a PNG/JPEG (max 5 MB / ~20 MP) and choose either **Upscale ×2**, **×3**, or **×4**.
3. Track progress live: status, stage (`decoding`, `upscaling`, `refinement`, …), queue position, ETA, worker count.
4. Cancel if needed, retry completed/failed jobs, or download the upscaled PNG artifact once done.
5. Visit `/admin` (admin accounts require `ADMIN_INVITE_CODE`) for queue stats, worker heartbeats, scale distribution, and a link to Bull Board.

## Troubleshooting

- `docker` missing inside WSL → enable Docker Desktop → Settings → Resources → WSL Integration → toggle **Ubuntu**.
- Persistent TLS handshake timeouts → configure a Docker registry mirror or proxy as shown in `docs/WSL_Docker_Setup.md`.
- Check Docker Desktop is logged in and running; restart it if `docker info` reports it cannot connect to the daemon.

## Enabling HTTPS (optional)

1. Create/mount certificates inside the Nginx container (e.g., volume-map `./certs/dev.crt` → `/etc/nginx/certs/dev.crt` and `dev.key`).
2. Extend `nginx/nginx.conf` with a TLS server block such as:

   ```nginx
   server {
     listen 443 ssl http2;
     server_name _;
     ssl_certificate     /etc/nginx/certs/dev.crt;
     ssl_certificate_key /etc/nginx/certs/dev.key;
     include             /etc/nginx/conf.d/ssl-params.conf;

     location /       { proxy_pass http://frontend_app;  include /etc/nginx/proxy_params; }
     location /api/   { proxy_pass http://backend_cluster; include /etc/nginx/proxy_params; }
     location /socket.io {
       proxy_pass http://backend_cluster;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "Upgrade";
       include /etc/nginx/proxy_params;
     }
   }
   ```

3. Reload Nginx (or rebuild the container) so JWT-authenticated traffic flows over HTTPS.
