# EcoVision Upscale Lite

EcoVision Upscale Lite is a small educational image-upscaling application. It accepts an image, queues an upscaling task, and lets a signed-in user follow its progress and open the generated PNG result.

## Overview

Lite demonstrates the basic parts of an image-processing service with a compact Python implementation: a browser interface, an HTTP API, task storage, a Redis-backed queue, and separate worker processes. It is intended to make this workflow easier to explore without the larger frontend and backend stack used by the full EcoVision Upscale application.

## Features

- Register an account, sign in, and sign out.
- Submit an image for 2x to 6x enlargement; uploads must be smaller than 5 MiB.
- View personal tasks, their status, progress, stage, and assigned worker.
- Cancel pending or running tasks and submit a finished or stopped task again.
- Open the generated PNG result from the task list.
- Run two Flask application instances behind an Nginx load balancer, with a worker for each instance.

## How It Works

1. The browser reads the selected image as a data URL and sends it with the requested scale to the Flask API.
2. The API validates and decodes the image with Pillow, stores a normalized PNG in `images/`, creates a task record in SQLite, and adds the task to a Redis sorted-set queue.
3. A worker requests a task from its assigned Flask instance, loads the source image, enlarges it with Pillow's nearest-neighbor resampling, and encodes the output as PNG.
4. The worker sends progress updates to the API. The browser refreshes the task list every three seconds.
5. When processing completes, the API stores the result PNG in `images/` and records its path and dimensions. The result link opens the image in the browser, where it can be saved.

The worker calculates the output image before its progress loop. The displayed progress and roughly three-minute duration are simulated with periodic updates; they do not represent the time Pillow spends resizing the image.

## Technology Stack

| Area | Technology |
| --- | --- |
| Browser interface | HTML, CSS, and vanilla JavaScript in `index.html` |
| API and web server | Python 3.11, Flask 3.0 |
| Image decoding and resizing | Pillow 11, nearest-neighbor resampling |
| Task and account storage | SQLite |
| Task queue | Redis 7 with the Python Redis client |
| Remote worker requests | Python Requests |
| Reverse proxy and load balancing | Nginx 1.27 Alpine |
| Local orchestration | Docker Compose |

## Project Structure

| Path | Purpose |
| --- | --- |
| `index.html` | Single-page interface, styles, and browser-side API calls. |
| `server.py` | Flask routes, registration and login, SQLite records, image storage, queue operations, and worker endpoints. |
| `worker_node.py` | Remote worker loop, image enlargement, and progress/result updates. |
| `requirements.txt` | Pinned Python package dependencies. |
| `Dockerfile` | Python image shared by the Flask application and worker containers. |
| `docker-compose.yml` | Defines the two app instances, two workers, Nginx load balancer, and Redis. |
| `nginx.conf` | Nginx upstream and port `8080` reverse-proxy configuration. |
| `tasks.sqlite` | Created at runtime for account, session, and task records. |
| `images/` | Created at runtime for uploaded and generated PNG images. |

## Getting Started

### Prerequisites

- Docker Engine with the Docker Compose plugin, or Docker Desktop with Compose support.
- Host port `8080` available.

The Docker image uses Python 3.11 and installs the pinned packages from `requirements.txt`; a separate local Python installation is not needed for the Compose setup.

### Installation and Configuration

Clone the repository and enter the Lite project directory:

```sh
git clone https://github.com/Delukich/Website.git
cd Website
```

Check out the `lite-version` branch before starting the application:

```sh
git switch lite-version
```

The Compose file supplies defaults for `REDIS_URL` and `WORKER_SECRET`, so an environment file is not required for a local run. To override either value, set it in the shell before starting Compose. The same `WORKER_SECRET` must be available to both app and worker containers.

PowerShell example for setting a private worker secret for the current terminal session:

```powershell
$env:WORKER_SECRET = [guid]::NewGuid().ToString("N")
```

## Running the Application

Build and start all Lite services in the background:

```sh
docker compose up --build -d
```

Open [http://localhost:8080](http://localhost:8080). To follow service logs or check their state:

```sh
docker compose ps
docker compose logs -f
```

Stop the services while keeping the SQLite database and images in the project directory:

```sh
docker compose down
```

Compose bind-mounts `tasks.sqlite` and `images/` from the project directory, so these files remain after the containers stop.

## Usage

1. Open the application and register with a username of at least three characters and a password of at least four characters.
2. Sign in with that account.
3. Choose an image smaller than 5 MiB and select an enlargement scale from 2x to 6x.
4. Start the task. The task table refreshes every three seconds and shows its status, progress, stage, and assigned worker.
5. When the task is complete, select its result link to open the PNG. Pending or running tasks can be canceled; a stopped or completed task can be submitted again.

## Lite vs Full Version

Lite is a deliberately simplified educational implementation of EcoVision Upscale. Both versions demonstrate image uploads and queued background work, but their implementation scope differs:

| Area | Lite | Full version (`main`) |
| --- | --- | --- |
| Browser application | One HTML page with vanilla JavaScript and inline CSS. | React application built with Vite and split into pages, components, and hooks. |
| API | Python and Flask in `server.py`. | Node.js and Express, with separate route, controller, middleware, and service modules. |
| Task and user data | SQLite database file in the project directory. | PostgreSQL managed through Sequelize models. |
| Queue and workers | Redis sorted set and two simple remote Python workers. | BullMQ on Redis, a separate Node.js worker, and an optional autoscaler. |
| Image processing | Pillow nearest-neighbor enlargement; progress timing is simulated. | Sharp-based resizing and image adjustments; progress timing is also demonstration-oriented. |
| Local deployment | One Compose file with two Flask instances, two workers, Redis, and Nginx. | Compose stack with PostgreSQL, Redis, two API instances, a worker, frontend, Nginx, and an optional autoscaler. |

Lite keeps the core upload, queue, worker, and result workflow while using fewer application layers and dependencies. The two versions have separate implementations; Lite does not provide the full version's React interface or PostgreSQL/BullMQ architecture.

## Limitations

- Nearest-neighbor enlargement is a basic pixel-resampling method, not AI super-resolution or advanced image enhancement.
- Progress and processing duration are simulated after the output is calculated.
- The app uses a local SQLite file and local image directory; it does not provide managed or replicated data storage.
- The interface polls for updates rather than using real-time push notifications.
- Authentication and password handling are educational examples. Passwords are stored as unsalted SHA-256 digests, so do not use real or reused credentials.
- The default Compose worker secret is intended for local development. Set a private `WORKER_SECRET` for any environment beyond a local demo.
- The Compose configuration serves HTTP on port `8080` and does not configure TLS.
- Lite does not include the full version's React frontend, PostgreSQL database, BullMQ queue, or optional worker autoscaler.

## License

No `LICENSE` file is present in this repository, so no license is currently specified. Check the repository for license terms before redistributing or reusing the code.
