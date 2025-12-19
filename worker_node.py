import argparse
import base64
import io
import os
import time
from urllib.parse import urljoin
import requests
from PIL import Image


def default_secret():
    return os.environ.get("WORKER_SECRET", "dev-worker-secret")


class RemoteWorker:
    def __init__(self, base_url, server_name, secret, idle_delay=2.0, step_delay=0.7):
        self.base_url = base_url.rstrip("/")
        self.server_name = server_name
        self.secret = secret
        self.idle_delay = idle_delay
        self.step_delay = step_delay
        self.session = requests.Session()

    def headers(self):
        return {"X-Worker-Secret": self.secret}

    def url(self, path):
        return urljoin(self.base_url + "/", path.lstrip("/"))

    def post(self, path, payload, timeout=30):
        response = self.session.post(
            self.url(path),
            json=payload,
            headers=self.headers(),
            timeout=timeout,
        )
        response.raise_for_status()
        return response.json()

    def download(self, path):
        response = self.session.get(self.url(path), timeout=60)
        response.raise_for_status()
        return response.content

    def run(self):
        print(f"[worker] Старт сервера {self.server_name} -> {self.base_url}")
        while True:
            task = self.claim()
            if not task:
                time.sleep(self.idle_delay)
                continue
            self.process(task)

    def claim(self):
        try:
            data = self.post("/worker/next", {"server": self.server_name})
        except requests.RequestException as exc:  # noqa: PERF203
            print(f"[worker] Не вдалося отримати задачу: {exc}")
            time.sleep(self.idle_delay)
            return None
        return data.get("task")

    def process(self, task):
        task_id = task.get("id")
        print(f"[worker:{self.server_name}] Виконуємо {task_id}")
        try:
            source_url = task.get("source_url")
            source_bytes = self.download(source_url)
            with Image.open(io.BytesIO(source_bytes)) as image:
                image.load()
                image = image.convert("RGBA")
                width, height = image.size
                scale = int(task.get("scale", 2) or 2)
                steps = int(task.get("steps", 100) or 100)
                new_size = (max(1, width * scale), max(1, height * scale))
                enlarged = image.resize(new_size, Image.NEAREST)
            for step in range(steps):
                percent = int(((step + 1) / steps) * 100)
                stage = f"{self.server_name}: {scale}x, крок {step + 1}/{steps}"
                status = self.post(
                    "/worker/update",
                    {
                        "task_id": task_id,
                        "server": self.server_name,
                        "progress": percent,
                        "stage": stage,
                    },
                ).get("status")
                if status != "in_progress":
                    print(f"[worker:{self.server_name}] Завершення {task_id}: {status}")
                    return
                time.sleep(self.step_delay)
            buffer = io.BytesIO()
            enlarged.save(buffer, format="PNG")
            encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
            result_text = f"{new_size[0]}x{new_size[1]} пікселів"
            self.post(
                "/worker/result",
                {
                    "task_id": task_id,
                    "server": self.server_name,
                    "result": result_text,
                    "image": encoded,
                },
            )
            print(f"[worker:{self.server_name}] Готово {task_id}")
        except requests.RequestException as exc: 
            print(f"[worker:{self.server_name}] Помилка мережі: {exc}")
            time.sleep(self.idle_delay)
        except Exception as exc:  
            print(f"[worker:{self.server_name}] Помилка обробки: {exc}")
            try:
                self.post(
                    "/worker/fail",
                    {
                        "task_id": task_id,
                        "server": self.server_name,
                        "message": str(exc),
                    },
                )
            except requests.RequestException:
                pass


def parse_args():
    parser = argparse.ArgumentParser(description="Remote worker for задачі масштабування")
    parser.add_argument("--server-url", required=True, help="Базова адреса Flask-сервера")
    parser.add_argument("--name", default="server-a", help="Ім'я сервера з APPLICATION_SERVERS")
    parser.add_argument(
        "--secret",
        default=default_secret(),
        help="Секрет для X-Worker-Secret (за замовчуванням WORKER_SECRET)",
    )
    parser.add_argument("--idle-delay", type=float, default=2.0, help="Затримка між спробами отримати задачу")
    parser.add_argument("--step-delay", type=float, default=0.7, help="Затримка між оновленнями прогресу")
    return parser.parse_args()


def main():
    args = parse_args()
    worker = RemoteWorker(
        base_url=args.server_url,
        server_name=args.name,
        secret=args.secret,
        idle_delay=args.idle_delay,
        step_delay=args.step_delay,
    )
    worker.run()


if __name__ == "__main__":
    main()
