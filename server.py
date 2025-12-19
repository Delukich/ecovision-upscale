import base64
import binascii
import hashlib
import io
import logging
import os
import secrets
import sqlite3
import uuid
from datetime import datetime, timezone
import redis
from flask import Flask, jsonify, request, send_from_directory
from PIL import Image

logging.getLogger("werkzeug").setLevel(logging.ERROR)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "tasks.sqlite")
IMAGE_DIR = os.path.join(BASE_DIR, "images")
MIN_SCALE = 2
MAX_SCALE = 6
MAX_ACTIVE_TASKS_PER_USER = 3
MAX_TOTAL_TASKS_PER_USER = 30
MAX_PENDING_TASKS = 6
PROCESS_BASE_STEPS = 260
APPLICATION_SERVERS = ("server-a", "server-b")
WORKER_SECRET = os.environ.get("WORKER_SECRET", "dev-worker-secret")
MAX_IMAGE_BYTES = 5 * 1024 * 1024
REDIS_URL = os.environ.get("REDIS_URL", "redis://127.0.0.1:6379/0")
REDIS_QUEUE_PREFIX = "task_queue"
AUTH_REQUIRED_ERROR = "Потрібна авторизація"
WORKER_FORBIDDEN_ERROR = "Заборонено"
INVALID_SERVER_ERROR = "Невідомий сервер"
TASK_IDENTIFIERS_ERROR = "Некоректні дані"
_redis_client = None
os.makedirs(IMAGE_DIR, exist_ok=True)


def connect():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def now_text():
    return datetime.utcnow().isoformat(timespec="seconds")


def init_db():
    with connect() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT UNIQUE NOT NULL,
                password TEXT NOT NULL
            )
            """
        )
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY(user_id) REFERENCES users(id)
            )
            """
        )
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                complexity INTEGER NOT NULL,
                status TEXT NOT NULL,
                progress INTEGER NOT NULL,
                stage TEXT NOT NULL,
                server_name TEXT NOT NULL,
                source_path TEXT NOT NULL,
                result_path TEXT,
                result TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(user_id) REFERENCES users(id)
            )
            """
        )
        conn.commit()
    ensure_task_columns()


def ensure_task_columns():
    with connect() as conn:
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(tasks)")}
        if "server_name" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN server_name TEXT DEFAULT ''")
            conn.execute(
                "UPDATE tasks SET server_name=? WHERE server_name='' OR server_name IS NULL",
                (APPLICATION_SERVERS[0],),
            )
            conn.commit()
        if "source_path" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN source_path TEXT DEFAULT ''")
            conn.commit()
        if "result_path" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN result_path TEXT DEFAULT ''")
            conn.commit()


def redis_client():
    global _redis_client
    if not REDIS_URL:
        return None
    if _redis_client is None:
        try:
            _redis_client = redis.Redis.from_url(REDIS_URL)
        except Exception as exc:  
            logging.warning("Failed to initialize Redis client: %s", exc)
            return None
    return _redis_client


def task_queue_key():
    return REDIS_QUEUE_PREFIX


def queue_score(created_at=None):
    moment = None
    if created_at:
        try:
            moment = datetime.fromisoformat(created_at)
        except ValueError:
            pass
    if not moment:
        moment = datetime.utcnow()
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.timestamp()


def enqueue_task(task_id, created_at=None):
    client = redis_client()
    if not client:
        return
    try:
        client.zadd(task_queue_key(), {task_id: queue_score(created_at)}, nx=True)
    except redis.RedisError:
        logging.warning("Redis enqueue failed for task %s", task_id)


def remove_task_from_queue(task_id):
    client = redis_client()
    if not client:
        return
    try:
        client.zrem(task_queue_key(), task_id)
    except redis.RedisError:
        logging.warning("Redis removal failed for task %s", task_id)


def pop_task_from_queue(client=None):
    if client is None:
        client = redis_client()
    if not client:
        return None
    try:
        result = client.zpopmin(task_queue_key())
    except redis.RedisError:
        logging.warning("Redis pop failed")
        return None
    if not result:
        return None
    value, _ = result[0]
    if isinstance(value, bytes):
        value = value.decode("utf-8")
    return value


def enqueue_pending_tasks(conn):
    client = redis_client()
    if not client:
        return 0
    rows = conn.execute(
        "SELECT id, created_at FROM tasks WHERE status='pending' ORDER BY created_at ASC",
        (),
    ).fetchall()
    if not rows:
        return 0
    payload = {row["id"]: queue_score(row["created_at"]) for row in rows}
    try:
        client.zadd(task_queue_key(), payload, nx=True)
    except redis.RedisError:
        logging.warning("Redis bulk enqueue failed")
        return 0
    return len(payload)


def claim_task_from_db(conn, server_name):
    row = conn.execute(
        "SELECT * FROM tasks WHERE status='pending' ORDER BY created_at ASC LIMIT 1",
        (),
    ).fetchone()
    if not row:
        return None
    conn.execute(
        "UPDATE tasks SET status='in_progress', stage=?, server_name=?, updated_at=? WHERE id=?",
        (f"Запущено на {server_name}", server_name, now_text(), row["id"]),
    )
    conn.commit()
    return conn.execute("SELECT * FROM tasks WHERE id=?", (row["id"],)).fetchone()


def claim_task_from_queue(conn, server_name):
    client = redis_client()
    if not client:
        return claim_task_from_db(conn, server_name)
    rehydrated = False
    while True:
        task_id = pop_task_from_queue(client)
        if not task_id:
            if not rehydrated:
                rehydrated = enqueue_pending_tasks(conn) > 0
                if rehydrated:
                    continue
            break
        row = conn.execute(
            "SELECT * FROM tasks WHERE id=?",
            (task_id,),
        ).fetchone()
        if not row:
            continue
        status = row["status"]
        if status not in ("pending", "in_progress"):
            continue
        if status == "pending":
            conn.execute(
                "UPDATE tasks SET status='in_progress', stage=?, server_name=?, updated_at=? WHERE id=?",
                (f"Запущено на {server_name}", server_name, now_text(), task_id),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        return row
    return None


def fetch_in_progress_task(conn, server_name):
    return conn.execute(
        "SELECT * FROM tasks WHERE server_name=? AND status='in_progress' ORDER BY updated_at ASC LIMIT 1",
        (server_name,),
    ).fetchone()


def rehydrate_queues():
    client = redis_client()
    if not client:
        return
    with connect() as conn:
        enqueue_pending_tasks(conn)


def hash_password(password):
    return hashlib.sha256(password.encode("utf-8")).hexdigest()


def auth_user():
    token = request.headers.get("X-Auth-Token", "").strip()
    if not token:
        return None
    with connect() as conn:
        row = conn.execute(
            """
            SELECT users.id, users.username
            FROM sessions
            JOIN users ON users.id = sessions.user_id
            WHERE sessions.token = ?
            """,
            (token,),
        ).fetchone()
    return row


def task_to_dict(row):
    data = {
        "id": row["id"],
        "title": row["title"],
        "complexity": row["complexity"],
        "scale": row["complexity"],
        "status": row["status"],
        "progress": row["progress"],
        "stage": row["stage"],
        "server": row["server_name"],
        "result": row["result"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    if row["result_path"]:
        data["result_url"] = f"/images/{row['result_path']}"
    if row["source_path"]:
        data["source_url"] = f"/images/{row['source_path']}"
    return data


def json_error(message, status_code):
    return jsonify({"error": message}), status_code


def request_payload():
    return request.get_json(silent=True) or {}


def worker_authorized():
    secret = request.headers.get("X-Worker-Secret", "").strip()
    if not secret or not WORKER_SECRET:
        return False
    try:
        return secrets.compare_digest(secret, WORKER_SECRET)
    except TypeError:
        return False


def validate_server_name(name):
    return name in APPLICATION_SERVERS


def image_file(name):
    safe = os.path.basename(name)
    return os.path.join(IMAGE_DIR, safe)


def decode_image_data(
    data_uri,
    *,
    empty_error,
    invalid_error,
    size_error=None,
    max_bytes=None,
):
    cleaned = (data_uri or "").strip()
    if not cleaned:
        raise ValueError(empty_error)
    if "," in cleaned:
        cleaned = cleaned.split(",", 1)[1]
    try:
        raw = base64.b64decode(cleaned, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise ValueError(invalid_error) from exc
    if max_bytes is not None and len(raw) >= max_bytes:
        raise ValueError(size_error or invalid_error)
    return raw


def load_image_from_bytes(raw, error_message):
    try:
        image = Image.open(io.BytesIO(raw))
        image.load()
    except Exception as exc:  
        raise ValueError(error_message) from exc
    return image.convert("RGBA")


def store_uploaded_image(data_uri):
    raw = decode_image_data(
        data_uri,
        empty_error="Порожнє зображення",
        invalid_error="Невірне зображення",
        size_error="Будь ласка, завантажуйте файли до 5 МБ",
        max_bytes=MAX_IMAGE_BYTES,
    )
    image = load_image_from_bytes(raw, "Неможливо прочитати зображення")
    filename = f"{uuid.uuid4()}_src.png"
    image.save(image_file(filename), format="PNG")
    return filename, image.size


def store_result_image(data_uri, task_id):
    raw = decode_image_data(
        data_uri,
        empty_error="Порожній результат",
        invalid_error="Невірне зображення результату",
    )
    image = load_image_from_bytes(raw, "Неможливо відкрити результат")
    filename = f"{task_id}_result.png"
    image.save(image_file(filename), format="PNG")
    return filename


def delete_image(name):
    path = image_file(name)
    try:
        os.remove(path)
    except OSError:
        pass


def select_server(conn):
    chosen = APPLICATION_SERVERS[0]
    load = None
    for name in APPLICATION_SERVERS:
        value = conn.execute(
            """
            SELECT COUNT(*) AS value
            FROM tasks
            WHERE server_name=? AND status IN ('pending','in_progress')
            """,
            (name,),
        ).fetchone()["value"]
        if load is None or value < load:
            load = value
            chosen = name
    return chosen


def task_limit_error(conn, user_id):
    active = conn.execute(
        "SELECT COUNT(*) AS value FROM tasks WHERE user_id=? AND status IN ('pending','in_progress')",
        (user_id,),
    ).fetchone()["value"]
    if active >= MAX_ACTIVE_TASKS_PER_USER:
        return "Перевищено кількість активних завдань", 400

    total = conn.execute(
        "SELECT COUNT(*) AS value FROM tasks WHERE user_id=?",
        (user_id,),
    ).fetchone()["value"]
    if total >= MAX_TOTAL_TASKS_PER_USER:
        return "Досягнуто максимум завдань у профілі", 400

    queued = conn.execute(
        "SELECT COUNT(*) AS value FROM tasks WHERE status='pending'",
        (),
    ).fetchone()["value"]
    if queued >= MAX_PENDING_TASKS:
        return "Черга сервісу повністю заповнена", 429

    return None


def insert_task(conn, user_id, title, scale_value, server_name, source_name):
    task_id = str(uuid.uuid4())
    now = now_text()
    stage_text = f"Очікує запуск ({scale_value}x)"

    conn.execute(
        """
        INSERT INTO tasks(
            id,
            user_id,
            title,
            complexity,
            status,
            progress,
            stage,
            server_name,
            source_path,
            result_path,
            created_at,
            updated_at
        )
        VALUES (?,?,?,?, 'pending',0,?, ?,?,?, ?, ?)
        """,
        (
            task_id,
            user_id,
            title,
            scale_value,
            stage_text,
            server_name,
            source_name,
            "",
            now,
            now,
        ),
    )
    conn.commit()
    return task_id, now


app = Flask(__name__, static_folder=".", static_url_path="")


@app.route("/")
def root_page():
    return send_from_directory(".", "index.html")


@app.route("/images/<path:name>")
def serve_image(name):
    safe_name = os.path.basename(name)
    return send_from_directory(IMAGE_DIR, safe_name)


@app.route("/auth/register", methods=["POST"])
def register_user():
    payload = request_payload()
    username = str(payload.get("username", "")).strip()
    password = str(payload.get("password", ""))
    if len(username) < 3 or len(password) < 4:
        return jsonify({"error": "Логін або пароль закороткі"}), 400
    with connect() as conn:
        try:
            conn.execute(
                "INSERT INTO users(username, password) VALUES (?,?)",
                (username, hash_password(password)),
            )
            conn.commit()
        except sqlite3.IntegrityError:
            return jsonify({"error": "Користувач існує"}), 409
    return jsonify({"status": "ok"})


@app.route("/auth/login", methods=["POST"])
def login_user():
    payload = request_payload()
    username = str(payload.get("username", "")).strip()
    password = str(payload.get("password", ""))
    with connect() as conn:
        row = conn.execute(
            "SELECT id, password FROM users WHERE username=?",
            (username,),
        ).fetchone()
        if not row or row["password"] != hash_password(password):
            return jsonify({"error": "Невірні дані"}), 401
        token = secrets.token_hex(20)
        conn.execute(
            "INSERT OR REPLACE INTO sessions(token, user_id, created_at) VALUES (?,?,?)",
            (token, row["id"], now_text()),
        )
        conn.commit()
    return jsonify({"token": token})


@app.route("/tasks", methods=["GET"])
def list_tasks():
    user = auth_user()
    if not user:
        return json_error(AUTH_REQUIRED_ERROR, 401)
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM tasks WHERE user_id=? ORDER BY created_at DESC",
            (user["id"],),
        ).fetchall()
    return jsonify({"items": [task_to_dict(row) for row in rows]})


@app.route("/tasks", methods=["POST"])
def create_task():
    user = auth_user()
    if not user:
        return json_error(AUTH_REQUIRED_ERROR, 401)
    payload = request_payload()
    title = str(payload.get("title", "")).strip() or "Задача"
    scale_value = int(payload.get("scale", payload.get("complexity", MIN_SCALE)))
    image_data = str(payload.get("image", "")).strip()
    if scale_value < MIN_SCALE:
        scale_value = MIN_SCALE
    if scale_value > MAX_SCALE:
        return jsonify({"error": "Перевищено максимально допустимий множник збільшення"}), 400
    if not image_data:
        return jsonify({"error": "Потрібно додати зображення"}), 400
    with connect() as conn:
        limit_error = task_limit_error(conn, user["id"])
        if limit_error:
            return json_error(*limit_error)
        server_name = select_server(conn)
        try:
            source_name, _ = store_uploaded_image(image_data)
        except ValueError as exc:
            return json_error(str(exc), 400)
        try:
            task_id, now = insert_task(conn, user["id"], title, scale_value, server_name, source_name)
        except Exception:
            delete_image(source_name)
            raise
    enqueue_task(task_id, now)
    return jsonify({"id": task_id})


@app.route("/tasks/<task_id>", methods=["GET"])
def read_task(task_id):
    user = auth_user()
    if not user:
        return json_error(AUTH_REQUIRED_ERROR, 401)
    with connect() as conn:
        row = conn.execute(
            "SELECT * FROM tasks WHERE id=? AND user_id=?",
            (task_id, user["id"]),
        ).fetchone()
    if not row:
        return jsonify({"error": "Задачу не знайдено"}), 404
    return jsonify(task_to_dict(row))

@app.route("/tasks/<task_id>/cancel", methods=["POST"])
def cancel_task(task_id):
    user = auth_user()
    if not user:
        return json_error(AUTH_REQUIRED_ERROR, 401)
    with connect() as conn:
        row = conn.execute(
            "SELECT status, server_name FROM tasks WHERE id=? AND user_id=?",
            (task_id, user["id"]),
        ).fetchone()
        if not row:
            return jsonify({"error": "Задачу не знайдено"}), 404
        if row["status"] not in ("pending", "in_progress"):
            return jsonify({"error": "Задачу не можна зупинити"}), 400
        conn.execute(
            "UPDATE tasks SET status='cancelled', stage='Скасовано користувачем', updated_at=? WHERE id=?",
            (now_text(), task_id),
        )
        conn.commit()
    remove_task_from_queue(task_id)
    return jsonify({"status": "cancelled"})


@app.route("/tasks/<task_id>/reprocess", methods=["POST"])
def reprocess_task(task_id):
    user = auth_user()
    if not user:
        return json_error(AUTH_REQUIRED_ERROR, 401)

    with connect() as conn:
        limit_error = task_limit_error(conn, user["id"])
        if limit_error:
            return json_error(*limit_error)

        row = conn.execute(
            "SELECT * FROM tasks WHERE id=? AND user_id=?",
            (task_id, user["id"]),
        ).fetchone()
        if not row:
            return json_error("Задачу не знайдено", 404)

        if row["status"] in ("pending", "in_progress"):
            return json_error("Задачу ще обробляють", 400)

        source_name = row["source_path"]
        if not source_name:
            return json_error("Відсутнє джерело зображення", 400)

        source_path = image_file(source_name)
        if not os.path.exists(source_path):
            return json_error("Файл не знайдено на диску", 400)

        server_name = select_server(conn)
        task_id, now = insert_task(
            conn,
            user["id"],
            row["title"],
            row["complexity"],
            server_name,
            source_name,
        )

    enqueue_task(task_id, now)
    return jsonify({"id": task_id})


@app.route("/worker/next", methods=["POST"])
def worker_next_task():
    if not worker_authorized():
        return json_error(WORKER_FORBIDDEN_ERROR, 403)
    payload = request_payload()
    server_name = str(payload.get("server", "")).strip()
    if not server_name or not validate_server_name(server_name):
        return json_error(INVALID_SERVER_ERROR, 400)
    with connect() as conn:
        row = claim_task_from_queue(conn, server_name)
        if not row:
            row = fetch_in_progress_task(conn, server_name)
        if not row:
            return jsonify({"task": None})
    task = task_to_dict(row)
    task["steps"] = PROCESS_BASE_STEPS + max(0, row["complexity"] * 5)
    return jsonify({"task": task})


@app.route("/worker/update", methods=["POST"])
def worker_update_task():
    if not worker_authorized():
        return json_error(WORKER_FORBIDDEN_ERROR, 403)
    payload = request_payload()
    task_id = str(payload.get("task_id", "")).strip()
    stage = str(payload.get("stage", "")).strip()
    server_name = str(payload.get("server", "")).strip()
    try:
        progress = int(payload.get("progress", 0))
    except (TypeError, ValueError):  
        progress = 0
    progress = max(0, min(100, progress))
    if not task_id or not server_name:
        return json_error(TASK_IDENTIFIERS_ERROR, 400)
    if not validate_server_name(server_name):
        return json_error(INVALID_SERVER_ERROR, 400)
    if not stage:
        stage = f"{server_name}: Робота"
    with connect() as conn:
        row = conn.execute(
            "SELECT status FROM tasks WHERE id=? AND server_name=?",
            (task_id, server_name),
        ).fetchone()
        if not row:
            return jsonify({"status": "not_found"}), 404
        status = row["status"]
        if status == "cancelled":
            return jsonify({"status": "cancelled"})
        if status != "in_progress":
            return jsonify({"status": status})
        conn.execute(
            "UPDATE tasks SET stage=?, progress=?, updated_at=? WHERE id=?",
            (stage, progress, now_text(), task_id),
        )
        conn.commit()
    return jsonify({"status": "in_progress"})


@app.route("/worker/result", methods=["POST"])
def worker_finish_task():
    if not worker_authorized():
        return json_error(WORKER_FORBIDDEN_ERROR, 403)
    payload = request_payload()
    task_id = str(payload.get("task_id", "")).strip()
    server_name = str(payload.get("server", "")).strip()
    result_text = str(payload.get("result", "")).strip() or "Готово"
    image_data = payload.get("image", "")
    if not task_id or not server_name:
        return json_error(TASK_IDENTIFIERS_ERROR, 400)
    if not validate_server_name(server_name):
        return json_error(INVALID_SERVER_ERROR, 400)
    try:
        filename = store_result_image(image_data, task_id)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    with connect() as conn:
        row = conn.execute(
            "SELECT status FROM tasks WHERE id=? AND server_name=?",
            (task_id, server_name),
        ).fetchone()
        if not row:
            return jsonify({"status": "not_found"}), 404
        if row["status"] == "cancelled":
            return jsonify({"status": "cancelled"}), 409
        conn.execute(
            """
            UPDATE tasks
            SET status='completed', progress=100, stage=?, result=?, result_path=?, updated_at=?
            WHERE id=?
            """,
            (f"Готово на {server_name}", result_text, filename, now_text(), task_id),
        )
        conn.commit()
    remove_task_from_queue(task_id)
    return jsonify({"status": "completed"})


@app.route("/worker/fail", methods=["POST"])
def worker_fail_task():
    if not worker_authorized():
        return json_error(WORKER_FORBIDDEN_ERROR, 403)
    payload = request_payload()
    task_id = str(payload.get("task_id", "")).strip()
    server_name = str(payload.get("server", "")).strip()
    message = str(payload.get("message", "Помилка"))
    if not task_id or not server_name:
        return json_error(TASK_IDENTIFIERS_ERROR, 400)
    if not validate_server_name(server_name):
        return json_error(INVALID_SERVER_ERROR, 400)
    with connect() as conn:
        conn.execute(
            "UPDATE tasks SET status='failed', stage=?, result=?, updated_at=? WHERE id=? AND server_name=?",
            (f"{server_name}: {message}", message, now_text(), task_id, server_name),
        )
        conn.commit()
    remove_task_from_queue(task_id)
    return jsonify({"status": "failed"})


init_db()
rehydrate_queues()


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000)
