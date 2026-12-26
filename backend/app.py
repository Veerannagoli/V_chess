import io
import json
import os
import re
import secrets
import sqlite3
import uuid
from contextlib import contextmanager
from functools import wraps
from pathlib import Path
from urllib.parse import parse_qs, urlparse, quote

from flask import (
    Flask,
    request,
    jsonify,
    session,
    send_from_directory,
    abort,
    redirect,
)
from werkzeug.utils import secure_filename
from PIL import Image, ImageOps


# ==================================================
# CONFIGURATION
# ==================================================

ROOT = Path(__file__).resolve().parent

UPLOADS = Path(
    os.environ.get("UPLOAD_FOLDER", str(ROOT / "uploads"))
)
UPLOADS.mkdir(parents=True, exist_ok=True)

DB_PATH = os.environ.get(
    "DATABASE_PATH",
    str(ROOT / "velocity_admin.db"),
)

ALLOWED_EXTENSIONS = {"png", "jpg", "jpeg", "webp", "gif"}
CONTENT_KINDS = {"gallery", "achievement", "coach", "youtube"}
CONTENT_STATUSES = {"published", "hidden"}

# Your Cloudflare Pages address, set in Render > Environment.
FRONTEND_URL = os.environ.get("FRONTEND_URL", "").strip().rstrip("/")

app = Flask(__name__, static_folder=None)

app.secret_key = os.environ.get(
    "SECRET_KEY",
    secrets.token_hex(32),
)

app.config.update(
    MAX_CONTENT_LENGTH=12 * 1024 * 1024,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "0") == "1",
)


# ==================================================
# DATABASE
# ==================================================

# TiDB / MySQL is used when MYSQL_HOST is set; otherwise a local SQLite file.
USE_MYSQL = bool(os.environ.get("MYSQL_HOST"))


class Row(dict):
    """Allow row["name"] and row[0], like sqlite3.Row."""

    def __getitem__(self, key):
        if isinstance(key, int):
            return list(self.values())[key]
        return super().__getitem__(key)


class Result:
    def __init__(self, cursor):
        self.lastrowid = cursor.lastrowid
        names = [column[0] for column in cursor.description or []]
        self.rows = [Row(zip(names, values)) for values in cursor.fetchall()] if names else []

    def fetchone(self):
        return self.rows[0] if self.rows else None

    def fetchall(self):
        return self.rows


class MySQL:
    def __init__(self):
        import mysql.connector

        ca = os.environ.get("MYSQL_SSL_CA", "")
        if not os.path.isfile(ca):
            ca = "/etc/ssl/certs/ca-certificates.crt"

        options = {
            "host": os.environ["MYSQL_HOST"],
            "port": int(os.environ.get("MYSQL_PORT", "4000")),
            "user": os.environ.get("MYSQL_USERNAME") or os.environ.get("MYSQL_USER"),
            "password": os.environ.get("MYSQL_PASSWORD", ""),
            "database": os.environ.get("MYSQL_DATABASE", "velocity_chess_academy"),
            "connection_timeout": 20,
        }
        if os.environ.get("MYSQL_SSL_DISABLED") == "1":  # local testing only
            options["ssl_disabled"] = True
        else:
            options.update(ssl_ca=ca, ssl_verify_cert=True, ssl_verify_identity=True)

        self.connection = mysql.connector.connect(**options)

    def execute(self, sql, params=()):
        sql = sql.replace("INSERT OR IGNORE", "INSERT IGNORE").replace("?", "%s")
        sql = re.sub(r"\bsettings \(key, value\)", "settings (`key`, `value`)", sql)
        sql = re.sub(r"\bWHERE key =", "WHERE `key` =", sql)
        cursor = self.connection.cursor(buffered=True)
        cursor.execute(sql, tuple(params))
        result = Result(cursor)
        cursor.close()
        return result

    def commit(self):
        self.connection.commit()

    def rollback(self):
        self.connection.rollback()

    def close(self):
        self.connection.close()


def init_mysql_tables(connection):
    connection.execute("""
        CREATE TABLE IF NOT EXISTS content (
            id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            kind VARCHAR(20) NOT NULL,
            title VARCHAR(160) NOT NULL DEFAULT '',
            description VARCHAR(1200) NOT NULL DEFAULT '',
            image VARCHAR(500) NOT NULL,
            sort_order INT NOT NULL DEFAULT 0,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            status VARCHAR(20) NOT NULL DEFAULT 'published',
            youtube_url VARCHAR(500) NOT NULL DEFAULT ''
        ) DEFAULT CHARSET=utf8mb4
    """)
    connection.execute("""
        CREATE TABLE IF NOT EXISTS settings (
            `key` VARCHAR(100) NOT NULL PRIMARY KEY,
            `value` VARCHAR(1000) NOT NULL
        ) DEFAULT CHARSET=utf8mb4
    """)
    connection.execute("""
        CREATE TABLE IF NOT EXISTS uploads (
            name VARCHAR(80) NOT NULL PRIMARY KEY,
            mime VARCHAR(40) NOT NULL,
            data LONGBLOB NOT NULL
        )
    """)


@contextmanager
def db():
    """Open a connection, commit on success, roll back on error, always close."""

    if USE_MYSQL:
        connection = MySQL()
    else:
        connection = sqlite3.connect(DB_PATH, timeout=10)
        connection.row_factory = sqlite3.Row

    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def init_db():
    """Create tables and safely migrate an existing SQLite database."""

    with db() as connection:
        if USE_MYSQL:
            init_mysql_tables(connection)
            columns = {row["Field"] for row in connection.execute("SHOW COLUMNS FROM content").fetchall()}
        else:
            connection.execute("""
                CREATE TABLE IF NOT EXISTS content (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    kind TEXT NOT NULL,
                    title TEXT NOT NULL DEFAULT '',
                    description TEXT NOT NULL DEFAULT '',
                    image TEXT NOT NULL,
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
            """)

            connection.execute("""
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                )
            """)

            columns = {
                row["name"]
                for row in connection.execute(
                    "PRAGMA table_info(content)"
                ).fetchall()
            }

        if "status" not in columns:
            connection.execute("""
                ALTER TABLE content
                ADD COLUMN status TEXT NOT NULL DEFAULT 'published'
            """)

        if "youtube_url" not in columns:
            connection.execute("""
                ALTER TABLE content
                ADD COLUMN youtube_url TEXT NOT NULL DEFAULT ''
            """)

        # Any unexpected status value is treated as published so that
        # existing records never disappear from the website by accident.
        connection.execute("""
            UPDATE content
            SET status = 'published'
            WHERE status IS NULL OR status NOT IN ('published', 'hidden')
        """)

        # Add demo records only if the database has no content.
        # Existing records and uploaded images are not overwritten.
        count = connection.execute(
            "SELECT COUNT(*) FROM content"
        ).fetchone()[0]

        if count == 0:
            for i in range(1, 8):
                connection.execute("""
                    INSERT INTO content
                    (kind, title, description, image, sort_order)
                    VALUES (?, ?, ?, ?, ?)
                """, (
                    "achievement",
                    f"Achievement {i}",
                    "",
                    f"assets/achievement-{i}.png",
                    i,
                ))

            for i in range(1, 11):
                connection.execute("""
                    INSERT INTO content
                    (kind, title, description, image, sort_order)
                    VALUES (?, ?, ?, ?, ?)
                """, (
                    "gallery",
                    f"Gallery image {i}",
                    "",
                    f"assets/image{i}.png",
                    i,
                ))

            for i in range(1, 21):
                connection.execute("""
                    INSERT INTO content
                    (kind, title, description, image, sort_order)
                    VALUES (?, ?, ?, ?, ?)
                """, (
                    "gallery",
                    f"Gallery image {i + 10}",
                    "",
                    f"assets/gallery-extra-{i:02d}.jpg",
                    i + 10,
                ))

            connection.execute("""
                INSERT INTO content
                (kind, title, description, image, sort_order)
                VALUES (?, ?, ?, ?, ?)
            """, (
                "coach",
                "IM Krishna Teja",
                "Founder & Head Coach, Velocity Chess Academy",
                "assets/coach-krishna-teja.png",
                1,
            ))

        connection.execute("""
            INSERT OR IGNORE INTO settings (key, value)
            VALUES ('intro', '')
        """)

        # The three YouTube cards that already exist on the public site
        # become editable records (added once; never re-added if deleted).
        seeded = connection.execute(
            "SELECT 1 FROM settings WHERE key = 'youtube_seeded'"
        ).fetchone()

        if not seeded:
            existing = connection.execute(
                "SELECT COUNT(*) FROM content WHERE kind = 'youtube'"
            ).fetchone()[0]

            if existing == 0:
                for order, (title, video_id) in enumerate([
                    ("Velocity Chess Academy", "Ai_6k0K2uIs"),
                    ("Training & Chess", "Y8B9Qj0PVYA"),
                    ("Learn. Think. Compete.", "ax3_Ryae_GY"),
                ], start=1):
                    connection.execute("""
                        INSERT INTO content
                        (kind, title, description, image, sort_order,
                         status, youtube_url)
                        VALUES ('youtube', ?, '', ?, ?, 'published', ?)
                    """, (
                        title,
                        youtube_thumbnail(video_id),
                        order,
                        f"https://www.youtube.com/watch?v={video_id}",
                    ))

            connection.execute("""
                INSERT OR IGNORE INTO settings (key, value)
                VALUES ('youtube_seeded', '1')
            """)


        # The separate "Student Achievements" category was merged into
        # "Achievements". Remove any leftover records from older versions.
        connection.execute("DELETE FROM content WHERE kind = 'student'")
        connection.execute("DELETE FROM settings WHERE key = 'student_seeded'")


# ==================================================
# AUTHENTICATION
# ==================================================

def admin_required(function):
    @wraps(function)
    def wrapper(*args, **kwargs):
        if not session.get("admin"):
            return jsonify({"error": "Login required"}), 401

        return function(*args, **kwargs)

    return wrapper


# ==================================================
# YOUTUBE HELPERS
# ==================================================

YOUTUBE_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{11}$")

YOUTUBE_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
}

YOUTUBE_SHORT_HOSTS = {"youtu.be", "www.youtu.be"}

YOUTUBE_ERROR = (
    "Enter a valid YouTube video link, for example "
    "https://www.youtube.com/watch?v=VIDEO_ID or https://youtu.be/VIDEO_ID."
)


def extract_youtube_id(value):
    """Return the 11-character video ID from a YouTube URL, or None."""

    value = (value or "").strip()

    if not value:
        return None

    try:
        parsed = urlparse(value)
        host = (parsed.hostname or "").lower()
    except ValueError:
        return None

    if parsed.scheme != "https":
        return None

    candidate = None

    if host in YOUTUBE_SHORT_HOSTS:
        candidate = parsed.path.strip("/").split("/")[0]

    elif host in YOUTUBE_HOSTS:
        parts = [part for part in parsed.path.split("/") if part]

        if parsed.path.rstrip("/") == "/watch":
            candidate = (parse_qs(parsed.query).get("v") or [""])[0]
        elif len(parts) >= 2 and parts[0] in {
            "embed", "shorts", "live", "v"
        }:
            candidate = parts[1]

    if candidate and YOUTUBE_ID_PATTERN.match(candidate):
        return candidate

    return None


def youtube_thumbnail(video_id):
    return f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"


def clean_youtube_url(value):
    """Validate a YouTube URL.

    Returns (url, error). An empty value is allowed and means
    "no video". A missing https:// prefix is added for convenience.
    """

    value = (value or "").strip()

    if not value:
        return "", None

    if len(value) > 500:
        return None, "The YouTube link is too long."

    if not re.match(r"^[a-z][a-z0-9+.-]*://", value, re.IGNORECASE):
        value = "https://" + value

    if not extract_youtube_id(value):
        return None, YOUTUBE_ERROR

    return value, None


def serialize(row):
    """Convert a database row to JSON, adding the parsed YouTube ID."""

    item = dict(row)
    item["created_at"] = str(item.get("created_at") or "")
    item["youtube_id"] = extract_youtube_id(item.get("youtube_url")) or ""

    return item


def read_text_fields(data, row=None, kind=None):
    """Read and validate title, description, status and YouTube URL.

    For an existing row, fields missing from `data` keep their saved value.
    Returns (fields, error).
    """

    def pick(name, default=""):
        if name in data:
            return data.get(name)

        return row[name] if row is not None else default

    title = str(pick("title") or "").strip()[:160]
    description = str(pick("description") or "").strip()[:1200]
    status = str(pick("status", "published") or "published").strip()

    if not title:
        return None, "Please enter a title."

    if status not in CONTENT_STATUSES:
        return None, "Publication status must be Published or Hidden."

    youtube_url, error = clean_youtube_url(pick("youtube_url"))

    if error:
        return None, error

    if kind == "youtube" and not youtube_url:
        return None, "Please enter a YouTube video link."

    return {
        "title": title,
        "description": description,
        "status": status,
        "youtube_url": youtube_url,
    }, None


# ==================================================
# IMAGE HELPERS
# ==================================================

def looks_like_image(header):
    """Check the file signature so a renamed file cannot be uploaded."""

    return (
        header.startswith(b"\x89PNG\r\n\x1a\n")
        or header.startswith(b"\xff\xd8\xff")
        or header.startswith((b"GIF87a", b"GIF89a"))
        or (header[:4] == b"RIFF" and header[8:12] == b"WEBP")
    )


def save_image(upload):
    if not upload or not upload.filename:
        return None, "Please choose an image."

    filename = secure_filename(upload.filename)

    if "." not in filename:
        return None, "Invalid image filename."

    extension = filename.rsplit(".", 1)[-1].lower()

    if extension not in ALLOWED_EXTENSIONS:
        return None, "Use PNG, JPG, WEBP or GIF."

    header = upload.stream.read(16)
    upload.stream.seek(0)

    if not looks_like_image(header):
        return None, "That file is not a valid image."

    data = upload.stream.read()

    # Shrink photos to save bandwidth and space. GIFs are kept as they are.
    if extension != "gif":
        try:
            image = ImageOps.exif_transpose(Image.open(io.BytesIO(data)))
            image.thumbnail((1400, 1400))
            output = io.BytesIO()
            image.save(output, "WEBP", quality=80)
        except Exception:
            return None, "That image could not be read."
        data, extension = output.getvalue(), "webp"

    stored_name = f"{uuid.uuid4().hex}.{extension}"

    if USE_MYSQL:
        # TiDB limits the size of one row.
        if len(data) > 5 * 1024 * 1024:
            return None, "That GIF is too large. The limit is 5 MB."
        with db() as connection:
            connection.execute(
                "INSERT INTO uploads (name, mime, data) VALUES (?, ?, ?)",
                (stored_name, f"image/{extension}", data),
            )
    else:
        (UPLOADS / stored_name).write_bytes(data)

    return f"/uploads/{stored_name}", None


def remove_uploaded_image(image_path):
    """Remove an uploaded file, never an image from the assets folder."""

    if not image_path or not image_path.startswith("/uploads/"):
        return

    filename = image_path.removeprefix("/uploads/")

    if not filename or Path(filename).name != filename:
        return

    if USE_MYSQL:
        with db() as connection:
            connection.execute("DELETE FROM uploads WHERE name = ?", (filename,))
        return

    try:
        (UPLOADS / filename).unlink(missing_ok=True)
    except OSError:
        app.logger.warning(
            "Could not delete uploaded image: %s",
            filename,
        )


init_db()


# ==================================================
# PUBLIC WEBSITE
# ==================================================

def published_rows():
    """Published items only: exactly what public visitors may see."""

    with db() as connection:
        rows = connection.execute(
            """
            SELECT * FROM content
            WHERE status = 'published'
            ORDER BY kind, sort_order, id
            """
        ).fetchall()

    return [serialize(row) for row in rows]


@app.get("/")
def home():
    return redirect(FRONTEND_URL or "/admin")


@app.get("/api/site")
def site_data():
    """Everything the public website needs, in one small request."""

    with db() as connection:
        total = connection.execute(
            "SELECT COUNT(*) FROM content WHERE kind = 'achievement'"
        ).fetchone()[0]

    response = jsonify({
        "content": published_rows(),
        "achievement_total": total,
    })
    response.headers["Cache-Control"] = "no-cache"
    return response


@app.get("/admin")
@app.get("/admin/")
def admin_page():
    return send_from_directory(ROOT / "admin", "index.html")


@app.get("/admin/<path:filename>")
def admin_assets(filename):
    if filename not in {"admin.css", "admin.js"}:
        abort(404)

    return send_from_directory(ROOT / "admin", filename)


@app.get("/uploads/<path:filename>")
def uploaded_file(filename):
    safe_name = secure_filename(filename)

    if safe_name != filename:
        abort(404)

    if USE_MYSQL:
        with db() as connection:
            row = connection.execute(
                "SELECT mime, data FROM uploads WHERE name = ?", (safe_name,)
            ).fetchone()

        if not row:
            abort(404)

        response = app.response_class(bytes(row["data"]), mimetype=row["mime"])
        response.headers["Cache-Control"] = "public, max-age=31536000"
        return response

    # Upload names are unique, so browsers can keep them for a long time.
    return send_from_directory(UPLOADS, safe_name, max_age=31536000)


@app.get("/assets/<path:filename>")
def site_asset(filename):
    """Built-in images now live on Cloudflare (used by the admin panel)."""

    if not FRONTEND_URL:
        abort(404)

    filename = re.sub(r"\.(png|jpe?g)$", ".webp", filename, flags=re.IGNORECASE)
    return redirect(f"{FRONTEND_URL}/assets/{quote(filename)}")


# ==================================================
# LOGIN API
# ==================================================

@app.post("/api/login")
def login():
    data = request.get_json(silent=True) or {}

    expected_username = os.environ.get("ADMIN_USERNAME")
    expected_password = os.environ.get("ADMIN_PASSWORD")

    if not expected_username or not expected_password:
        return jsonify({
            "error": (
                "Set ADMIN_USERNAME and ADMIN_PASSWORD "
                "in your .env file."
            )
        }), 503

    username = str(data.get("username", ""))
    password = str(data.get("password", ""))

    if (
        secrets.compare_digest(username, expected_username)
        and secrets.compare_digest(password, expected_password)
    ):
        session.clear()
        session["admin"] = True

        return jsonify({"ok": True})

    return jsonify({
        "error": "Incorrect username or password."
    }), 401


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify({"ok": True})


@app.get("/api/session")
def session_status():
    return jsonify({
        "authenticated": bool(session.get("admin"))
    })


# ==================================================
# CONTENT API — LIST
# ==================================================

def list_content(kind, published_only):
    clauses, params = [], []

    if kind:
        clauses.append("kind = ?")
        params.append(kind)

    if published_only:
        clauses.append("status = 'published'")

    where = ("WHERE " + " AND ".join(clauses)) if clauses else ""

    with db() as connection:
        rows = connection.execute(
            f"SELECT * FROM content {where} ORDER BY kind, sort_order, id",
            params,
        ).fetchall()

    return [serialize(row) for row in rows]


@app.get("/api/content")
def get_public_content():
    """Public API: Published items only, for everyone (even admins)."""

    kind = request.args.get("kind")

    if kind and kind not in CONTENT_KINDS:
        return jsonify({"error": "Invalid content type."}), 400

    response = jsonify(list_content(kind, published_only=True))
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/admin/content")
@admin_required
def get_admin_content():
    """Admin API: Published and Hidden items."""

    kind = request.args.get("kind")

    if kind and kind not in CONTENT_KINDS:
        return jsonify({"error": "Invalid content type."}), 400

    response = jsonify(list_content(kind, published_only=False))
    response.headers["Cache-Control"] = "no-store"
    return response


# ==================================================
# CONTENT API — ADD
# ==================================================

@app.post("/api/content")
@admin_required
def add_content():
    kind = request.form.get("kind", "").strip()

    if kind not in CONTENT_KINDS:
        return jsonify({"error": "Invalid content type."}), 400

    fields, error = read_text_fields(request.form, kind=kind)

    if error:
        return jsonify({"error": error}), 400

    if kind == "youtube":
        # Video cards use YouTube's own thumbnail; no upload is needed.
        image_path = youtube_thumbnail(extract_youtube_id(fields["youtube_url"]))
    else:
        # Gallery photos, achievements and coach profiles all show an
        # image on the public website, so a new item needs one.
        image_path, error = save_image(request.files.get("image"))

        if error:
            return jsonify({"error": error}), 400

    try:
        with db() as connection:
            next_order = connection.execute(
                """
                SELECT COALESCE(MAX(sort_order), 0) + 1
                FROM content WHERE kind = ?
                """,
                (kind,),
            ).fetchone()[0]

            cursor = connection.execute(
                """
                INSERT INTO content
                (kind, title, description, image, sort_order,
                 status, youtube_url)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    kind,
                    fields["title"],
                    fields["description"],
                    image_path,
                    next_order,
                    fields["status"],
                    fields["youtube_url"],
                ),
            )

            row = connection.execute(
                "SELECT * FROM content WHERE id = ?",
                (cursor.lastrowid,),
            ).fetchone()

        return jsonify(serialize(row)), 201

    except Exception:
        remove_uploaded_image(image_path)
        app.logger.exception("Failed to add content.")

        return jsonify({
            "error": "Could not save content."
        }), 500


# ==================================================
# CONTENT API — EDIT (details, status, YouTube URL, optional image)
# ==================================================

@app.patch("/api/content/<int:item_id>")
@admin_required
def update_content(item_id):
    """Update an existing item in one request.

    Accepts JSON (text fields only) or multipart form data (text fields
    plus an optional replacement image). If no new image is sent, the
    saved image is left untouched.
    """

    if request.mimetype == "multipart/form-data":
        data = request.form
        upload = request.files.get("image")
    else:
        data = request.get_json(silent=True) or {}
        upload = None

    with db() as connection:
        row = connection.execute(
            "SELECT * FROM content WHERE id = ?",
            (item_id,),
        ).fetchone()

    if not row:
        return jsonify({"error": "Item not found."}), 404

    fields, error = read_text_fields(data, row, kind=row["kind"])

    if error:
        return jsonify({"error": error}), 400

    new_image = None

    if row["kind"] == "youtube":
        # Keep the thumbnail in step with the saved video link.
        new_image = youtube_thumbnail(extract_youtube_id(fields["youtube_url"]))
    elif upload and upload.filename:
        new_image, error = save_image(upload)

        if error:
            return jsonify({"error": error}), 400

    try:
        with db() as connection:
            connection.execute(
                """
                UPDATE content
                SET title = ?,
                    description = ?,
                    status = ?,
                    youtube_url = ?,
                    image = ?
                WHERE id = ?
                """,
                (
                    fields["title"],
                    fields["description"],
                    fields["status"],
                    fields["youtube_url"],
                    new_image or row["image"],
                    item_id,
                ),
            )

            updated = connection.execute(
                "SELECT * FROM content WHERE id = ?",
                (item_id,),
            ).fetchone()

    except Exception:
        remove_uploaded_image(new_image)
        app.logger.exception("Failed to update content.")

        return jsonify({"error": "Could not save changes."}), 500

    # Only after the database update succeeded, remove the replaced file.
    # Original images in assets/ are never deleted.
    if new_image:
        remove_uploaded_image(row["image"])

    return jsonify(serialize(updated))


# ==================================================
# CONTENT API — REPLACE IMAGE ONLY (kept for compatibility)
# ==================================================

@app.put("/api/content/<int:item_id>/image")
@admin_required
def replace_content_image(item_id):
    with db() as connection:
        row = connection.execute(
            "SELECT * FROM content WHERE id = ?",
            (item_id,),
        ).fetchone()

    if not row:
        return jsonify({"error": "Item not found."}), 404

    if row["kind"] == "youtube":
        return jsonify({
            "error": "Video links use YouTube's thumbnail."
        }), 400

    new_image, error = save_image(request.files.get("image"))

    if error:
        return jsonify({"error": error}), 400

    try:
        with db() as connection:
            connection.execute(
                "UPDATE content SET image = ? WHERE id = ?",
                (new_image, item_id),
            )

            updated = connection.execute(
                "SELECT * FROM content WHERE id = ?",
                (item_id,),
            ).fetchone()

    except Exception:
        remove_uploaded_image(new_image)
        app.logger.exception("Failed to replace image.")

        return jsonify({"error": "Could not replace image."}), 500

    remove_uploaded_image(row["image"])

    return jsonify(serialize(updated))


# ==================================================
# CONTENT API — DELETE
# ==================================================

@app.delete("/api/content/<int:item_id>")
@admin_required
def delete_content(item_id):
    with db() as connection:
        row = connection.execute(
            "SELECT * FROM content WHERE id = ?",
            (item_id,),
        ).fetchone()

        if not row:
            return jsonify({"error": "Item not found."}), 404

        image_path = row["image"]

        connection.execute(
            "DELETE FROM content WHERE id = ?",
            (item_id,),
        )

    remove_uploaded_image(image_path)

    return jsonify({"ok": True})


# ==================================================
# SECURITY HEADERS
# ==================================================

CONTENT_SECURITY_POLICY = "; ".join([
    "default-src 'self'",
    f"img-src 'self' data: blob: https://i.ytimg.com {FRONTEND_URL}",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "script-src 'self' 'unsafe-inline'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
])


@app.after_request
def add_security_headers(response):
    # Only the public website may read the public data.
    if FRONTEND_URL and request.path in {"/api/site", "/api/content"} and request.method == "GET":
        response.headers["Access-Control-Allow-Origin"] = FRONTEND_URL

    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    response.headers.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)

    if app.config.get("SESSION_COOKIE_SECURE"):
        response.headers.setdefault(
            "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
        )

    return response


# ==================================================
# JSON ERRORS FOR THE API
# ==================================================

@app.errorhandler(413)
def file_too_large(_error):
    return jsonify({
        "error": "The image is too large. The limit is 12 MB."
    }), 413


@app.errorhandler(405)
def method_not_allowed(_error):
    if request.path.startswith("/api/"):
        return jsonify({"error": "Method not allowed."}), 405

    return "Method Not Allowed", 405


# ==================================================
# HEALTH CHECK AND STARTUP
# ==================================================

@app.get("/health")
def health():
    return jsonify({"ok": True})


if __name__ == "__main__":
    app.run(
        host="127.0.0.1",
        port=int(os.environ.get("PORT", "5000")),
        debug=False,
    )
