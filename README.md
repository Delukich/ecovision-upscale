# EcoVision Upscale

EcoVision Upscale is a web application for submitting images to a background upscaling queue, tracking task progress, and downloading completed PNG results. It demonstrates a React interface backed by a Node.js API, PostgreSQL, Redis/BullMQ workers, Socket.IO updates, and an Nginx reverse proxy.

The image pipeline uses Sharp for conventional resizing and image adjustments. It does **not** use a machine-learning model or provide AI super-resolution.

## The problem it addresses

Image processing can take longer than a normal web request. EcoVision accepts an upload, records a task, queues the work, and lets the user check progress while a background worker processes the image. The dashboard also supports task cancellation, retry, result metadata, and downloads.

## Features

- Register and sign in with session-backed bearer tokens.
- Upload PNG or JPEG images up to 5 MiB and 20 megapixels.
- Select ×2, ×3, or ×4 output scaling.
- Track task status, progress, queue position, and queue estimates through Socket.IO.
- Cancel waiting or active work; retry completed, failed, or canceled tasks.
- View result metadata and download the generated PNG.
- View queue and worker metrics as an administrator, with a Bull Board queue view.
- Run two API instances behind Nginx and share task state, queue events, and image files through PostgreSQL, Redis, and a named Docker volume.
- Optionally run a Compose-based worker autoscaler.

## Screenshots

Screenshots are not included yet. Add authentic captures of the sign-in page, task dashboard, and administrator view when they are available.

## Architecture

```mermaid
flowchart LR
    B[Browser: React application] --> N[Nginx: port 80]
    N -->|static files| F[Frontend Nginx]
    N -->|/api and /socket.io| A1[Express API 1]
    N -->|/api and /socket.io| A2[Express API 2]
    A1 -->|SQL| P[(PostgreSQL)]
    A2 -->|SQL| P
    A1 -->|jobs and queue events| R[(Redis: BullMQ)]
    A2 -->|jobs and queue events| R
    R --> W[Worker containers]
    W -->|task and result records| P
    A1 --- V[(uploads_data volume)]
    A2 --- V
    W --- V
    A1 -->|Socket.IO events| B
    A2 -->|Socket.IO events| B
    S[Optional autoscaler] -->|Docker socket / Compose| W
```

Nginx serves the built frontend and proxies API and Socket.IO traffic. IP-based upstream affinity keeps a client's Engine.IO polling session on the same API instance. Both APIs consume the shared BullMQ event stream and emit updates to their connected clients. API and worker containers mount the same `uploads_data` volume so workers can read uploads and APIs can serve result files.

The default Compose stack has two API instances and one worker container. The optional autoscaler profile can scale the worker service based on queue activity. This is a demonstration architecture; it does not by itself guarantee high availability or production fault tolerance.

## Technology

| Area | Technology |
| --- | --- |
| Frontend | React 18, Vite, React Router, Axios, Socket.IO Client |
| API | Node.js 22, Express 4, Socket.IO |
| Image processing | Sharp |
| Data and queue | PostgreSQL 14, Sequelize 6, Redis 7, BullMQ 5 |
| Proxy and web serving | Nginx 1.28 |
| Local orchestration | Docker Compose |

## How processing works

1. The browser uploads a PNG or JPEG to the authenticated task API.
2. The API validates the image content, dimensions, size, scale, and per-user task limit; it records the task and adds a BullMQ job.
3. A worker reads the original image from shared storage, resizes it with Sharp, applies image adjustments, and stores a PNG result.
4. The worker records the result in PostgreSQL and reports progress through BullMQ. The API instances publish task and queue updates to their connected Socket.IO clients.
5. The owner can view result metadata or download the completed PNG through the authenticated API.

Progress and processing duration are simulated for demonstration purposes. The image decoding, resizing, and output generation are performed by Sharp.

## Requirements

- Docker Engine with the Docker Compose plugin, or Docker Desktop with Compose support.
- A free host port `80` for the Nginx service.

For running the JavaScript checks outside Docker, use Node.js 22 and npm. PostgreSQL, Redis, and shared file storage are needed to run the application components outside Compose.

## Installation and startup

Clone the published repository using its GitHub clone URL, then enter the cloned directory. Create a local environment file from the example:

```sh
git clone https://github.com/Delukich/Website.git
cd Website
```

PowerShell:

```powershell
Copy-Item .env.example .env
```

macOS, Linux, or WSL:

```sh
cp .env.example .env
```

Edit `.env` and replace every required placeholder. Set `DATABASE_URL` credentials to match `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB`. Set `JWT_SECRET` to a private random value of at least 32 characters. If a password contains URL-reserved characters, percent-encode them inside `DATABASE_URL`.

Build and start the default stack:

```sh
docker compose up --build
```

The command stays attached to the logs. Open [http://localhost](http://localhost). To start in the background, use `docker compose up --build -d`, then inspect it with `docker compose ps` and `docker compose logs -f`.

To stop containers while preserving named volumes, use `docker compose down` (or `docker compose stop` to leave the containers in place). **Do not add `-v`** unless you explicitly intend to erase the local database, Redis, and uploaded files.

The frontend is served through Nginx on port 80. API containers listen on port 8080 inside the Compose network; PostgreSQL and Redis are also internal and are not published on host ports. Requests to the API go through Nginx under `/api`.

## Environment configuration

### Variables read by Docker Compose from `.env`

| Variable | Required | Default / purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection URL used by API and worker. In Compose, the host is `db`. |
| `REDIS_URL` | Yes | Redis connection URL used by API, worker, and optional autoscaler. In Compose, the host is `redis`. |
| `JWT_SECRET` | Yes | Signing secret; the application requires at least 32 characters. Keep it private. |
| `POSTGRES_USER` | Yes | Initial PostgreSQL user; must match `DATABASE_URL`. |
| `POSTGRES_PASSWORD` | Yes | Initial PostgreSQL password; must match `DATABASE_URL`. |
| `POSTGRES_DB` | No | Database name; defaults to `ecovision_db` and must match `DATABASE_URL`. |
| `ADMIN_INVITE_CODE` | No | Blank disables admin registration. When set, a matching invite code during registration creates an administrator account. |
| `CORS_ORIGINS` | No | Allowed browser origins, comma-separated; defaults to `http://localhost`. |
| `DOCKER_GID` | No | Group ID added to the optional autoscaler container; defaults to `0`. Relevant only with the `autoscaling` profile. |

The sample `.env.example` contains the Compose interpolation variables. The settings below are assigned directly in `docker-compose.yml`; adding a same-named value to `.env` does not override them. Change the Compose file to tune the container values.

| Runtime setting | Value in Compose | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | Internal API listener. |
| `UPLOAD_DIR`, `RESULTS_DIR` | `/app/uploads`, `/app/uploads/results` | Shared originals and generated results. |
| `QUEUE_NAME` | `analysis` | BullMQ queue used by API, worker, and autoscaler. |
| `MAX_UPLOAD_BYTES` | `5242880` | Upload limit (5 MiB). |
| `MAX_ACTIVE_TASKS_PER_USER` | `3` | Concurrent waiting/active task limit. |
| `MAX_STORED_TASKS_PER_USER` | `50` | Task-history retention target. |
| `SESSION_TTL_HOURS` | `12` | Session duration. |
| `MAX_PIXEL_COUNT` | `20000000` | Maximum accepted input pixel count. |
| `MAX_COMPLEXITY_SCORE` | `80000000` | Maximum image/scale complexity score. |
| `SIM_MIN_SECONDS`, `SIM_MAX_SECONDS` | `180`, `360` | Estimated demo processing-time bounds. |
| `WORKER_HEARTBEAT_TTL` | `30` seconds | Worker heartbeat lifetime. |
| `WORKER_INSTANCE_COUNT` | `1` | Worker processes per container in Compose. |
| `MIN_SIMULATED_MS`, `MAX_SIMULATED_MS` | `180000`, `360000` | Worker demo-processing duration bounds. |
| `AUTOSCALE_INTERVAL_MS` | `15000` | Optional autoscaler polling interval. |
| `MIN_WORKERS`, `MAX_WORKERS` | `2`, `4` | Optional autoscaler worker bounds. |
| `AUTOSCALE_WAITING_THRESHOLD` | `3` | Waiting-job threshold for scaling up. |
| `AUTOSCALE_IDLE_MS` | `180000` | Idle time before scaling down. |
| `AUTOSCALE_DOCKER_BIN` | `docker` | Docker CLI executable used by the autoscaler. |
| `AUTOSCALE_COMPOSE_PATH` | `/workspace` | Read-only mounted Compose project path. |
| `AUTOSCALE_TARGET_SERVICES` | `worker` | Compose service the autoscaler scales. |

For direct backend execution, additional optional variables are `DB_SSL` (default `false`), `BCRYPT_ROUNDS` (default `10`), and `SUPPORTED_MIME_TYPES` (default `image/jpeg,image/png`). The worker also supports `WORKER_BASE_NAME` (default `worker`), `WORKER_INSTANCE_COUNT` (default `2` outside Compose), and explicit `WORKER_ID` or comma-separated `WORKER_IDS` for naming worker processes. The API uses `INSTANCE_NAME` internally to coordinate database initialization; Compose sets it to `api1` and `api2`.

The frontend reads `VITE_API_BASE_URL` at Vite build time; it defaults to `/api`. Set it when building a frontend for a separately hosted API. Changing the `frontend` service's runtime environment does not rewrite the already-built JavaScript bundle.

PostgreSQL reads its initialization credentials when the database volume is first created. Changing the Compose variables later does not change credentials inside an already initialized volume.

## Using the application

1. Open `http://localhost` and choose **Create an account**.
2. Sign in and select a PNG or JPEG image no larger than 5 MiB or 20 megapixels.
3. Choose ×2, ×3, or ×4 and start the task.
4. Follow its status and progress in Task History. Open Metadata for available input, timing, processing, and result details.
5. Download a result after the task reaches Completed. Waiting and active tasks can be canceled; completed, failed, and canceled tasks can be retried.

The current implementation outputs PNG files. Resizing is conventional interpolation and sharpening, not AI super-resolution.

## Administrator access

There is no default administrator account. Leave `ADMIN_INVITE_CODE` blank to disable admin registration. To register an administrator, set a private invite code in `.env`, start or restart the API services so they receive it, then provide the same code in the registration form. Keep this code private and do not publish it in screenshots or support logs.

Administrators can view the queue and worker overview at `/admin`, queue metrics at the admin-protected `/api/tasks/metrics` endpoint, and Bull Board at `/api/admin/queues`. The admin API routes require an authenticated administrator session.

## Docker Compose services

| Service | Responsibility | Host exposure |
| --- | --- | --- |
| `frontend` | Serves the Vite production build using Nginx. | Internal only |
| `nginx` | Serves the site and proxies `/api` and `/socket.io` to the API upstream. | `80` |
| `api1`, `api2` | Authenticated Express API instances, Socket.IO servers, and BullMQ event listeners. | Internal only (`8080`) |
| `worker` | Processes queued image tasks; shares the uploads volume. | No published port |
| `db` | PostgreSQL task, result, user, and session data. | Compose network only (`5432`) |
| `redis` | BullMQ queue and Redis-backed coordination. | Compose network only (`6379`) |
| `autoscaler` | Optional Compose worker scaler, enabled with the `autoscaling` profile. | No published port; mounts Docker socket |

Start the optional autoscaler profile with:

```sh
docker compose --profile autoscaling up --build
```

The autoscaler needs Docker socket access and can control the Docker host. Enable it only on a trusted machine. The Compose configuration targets the project name `website`; changing project naming or Compose paths requires reviewing the autoscaler settings. The default stack does not mount the Docker socket.

Named volumes store PostgreSQL data (`postgres_data`), Redis data (`redis_data`), and uploads/results (`uploads_data`). `docker compose down` preserves them. Avoid destructive volume commands when you need to keep application data.

## API overview

All API routes are available through Nginx under `/api`. Protected routes require `Authorization: Bearer <token>`.

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | Public, rate-limited | Create a user account; an enabled matching invite code can grant admin role. |
| `POST` | `/api/auth/login` | Public, rate-limited | Sign in and receive a bearer token. |
| `POST` | `/api/auth/logout` | Authenticated | Revoke the current session. |
| `GET` | `/api/profile` | Authenticated | Return the current user profile. |
| `GET` | `/api/tasks` | Authenticated | List the current user's tasks. |
| `POST` | `/api/tasks` | Authenticated | Upload an image and queue a task (`multipart/form-data`, field `image`). |
| `GET` | `/api/tasks/:id` | Task owner | Read a task. |
| `DELETE` | `/api/tasks/:id` | Task owner | Cancel a waiting or active task. |
| `POST` | `/api/tasks/:id/retry` | Task owner | Retry a completed, failed, or canceled task. |
| `GET` | `/api/tasks/:id/result-json` | Task owner | Read completed result metadata. |
| `GET` | `/api/tasks/:id/download` | Task owner | Download a completed result file. |
| `GET` | `/api/tasks/metrics` | Administrator | Read queue counts. |
| `GET` | `/api/admin/overview` | Administrator | Read queue and worker overview. |
| `GET` | `/api/admin/queues` | Administrator | Open Bull Board. |

The API also exposes an internal `/healthz` readiness endpoint used by Compose health checks. Nginx does not publish API container port 8080 directly to the host.

## Tests and checks

Run backend tests:

```sh
cd backend
npm ci
npm test
```

Run frontend static checks and production build:

```sh
cd frontend
npm ci
npm run lint
npm run build
```

The backend test command uses Node's built-in test runner. The frontend package currently defines lint and build scripts, but no frontend test script. Docker Compose runtime/integration checks are separate from these package commands.

## Security notes

- Keep `.env` private; only `.env.example` belongs in version control.
- Use a unique, random `JWT_SECRET` of at least 32 characters and a private admin invite code.
- The API validates image content and applies size, pixel, complexity, and per-user task limits. Task and result routes enforce user ownership; admin routes require the administrator role.
- Registration and login use Redis-backed rate limits. User passwords are hashed, and server-side sessions can be revoked.
- PostgreSQL and Redis have no host-published ports in the default Compose file. Do not expose them publicly.
- The default Nginx configuration serves HTTP only. Put the app behind a correctly configured TLS-terminating reverse proxy before sending credentials or private images over an untrusted network.
- The optional autoscaler mounts `/var/run/docker.sock`; access to that socket is highly privileged.

## Known limitations

- Processing progress and estimated duration are demonstration-oriented and simulated; they are not measurements of actual image work.
- Sharp interpolation is not neural super-resolution. Only PNG/JPEG inputs are accepted and the output is PNG.
- The Compose stack is configured for local/demo use: HTTP only, a fixed PostgreSQL 14 image, and fixed container tuning values. PostgreSQL 14 reached end of life on November 12, 2026 and no longer receives fixes; use a supported PostgreSQL major version for a deployment and plan a data migration before changing the image ([PostgreSQL versioning policy](https://www.postgresql.org/support/versioning/)).
- Sequelize initializes missing tables, but the repository does not include a database migration system. Plan and test schema changes before upgrading an existing database volume.
- There is no frontend automated test suite or CI workflow in the repository at this time.
- No screenshots or public project website are included.

## Project structure

```text
.
├── backend/
│   ├── Dockerfile
│   ├── package.json
│   ├── src/
│   │   ├── config/          # PostgreSQL and Redis connections
│   │   ├── controllers/     # Auth, task, and admin request handling
│   │   ├── middleware/      # Authentication and rate limiting
│   │   ├── models/          # Sequelize models
│   │   ├── routes/          # Express routes
│   │   ├── services/        # Sharp image pipeline
│   │   ├── utils/           # Serialization, validation, and queue helpers
│   │   └── worker/          # BullMQ worker and optional autoscaler
│   └── test/                # Backend automated tests
├── frontend/
│   ├── Dockerfile
│   ├── nginx.conf
│   ├── package.json
│   └── src/                 # React pages, components, API client, and socket hook
├── nginx/
│   ├── Dockerfile
│   └── nginx.conf           # Main reverse-proxy configuration
├── .env.example
├── .gitignore
├── .dockerignore
├── docker-compose.yml
└── README.md
```

## Planned improvements

Potential follow-up work includes capturing real screenshots, adding frontend component/end-to-end tests and CI, introducing reviewed database migrations, and adding a documented TLS deployment configuration. These are plans, not current features.
