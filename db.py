"""SQLite persistence for student accounts, sessions, attempts, and daily AI quotas."""

import datetime
import hashlib
import hmac
import os
import secrets
import sqlite3
from pathlib import Path
from typing import Any, Dict, List, Optional

DB_PATH = Path(__file__).resolve().parent / "ielts.db"


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                level TEXT DEFAULT 'B2',
                target_band REAL DEFAULT 7.5,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS attempts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                module TEXT NOT NULL,
                title TEXT NOT NULL,
                band REAL NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS daily_usage (
                usage_key TEXT NOT NULL,
                usage_date TEXT NOT NULL,
                count INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (usage_key, usage_date)
            );
            CREATE TABLE IF NOT EXISTS coach_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_key TEXT NOT NULL,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS coach_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                emotion TEXT DEFAULT 'neutral',
                created_at TEXT NOT NULL,
                FOREIGN KEY (session_id) REFERENCES coach_sessions(id) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS user_memory (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_key TEXT NOT NULL,
                fact TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS peer_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sender_id INTEGER NOT NULL,
                receiver_id INTEGER NOT NULL,
                message TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            """
        )
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()]
        if "level" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN level TEXT DEFAULT 'B2'")


def _hash_password(password: str, salt: Optional[str] = None) -> str:
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000)
    return f"{salt}${dk.hex()}"


def _verify_password(password: str, stored: str) -> bool:
    try:
        salt, expected = stored.split("$", 1)
    except ValueError:
        return False
    actual = _hash_password(password, salt).split("$", 1)[1]
    return hmac.compare_digest(actual, expected)


def create_user(name: str, email: str, password: str, target_band: float = 7.5) -> Dict[str, Any]:
    now = datetime.datetime.utcnow().isoformat()
    pw_hash = _hash_password(password)
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO users (name, email, password_hash, target_band, created_at) VALUES (?, ?, ?, ?, ?)",
            (name.strip(), email.strip().lower(), pw_hash, target_band, now),
        )
        user_id = cur.lastrowid
        token = secrets.token_urlsafe(32)
        conn.execute("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)", (token, user_id, now))
    return {"token": token, "user": {"id": user_id, "name": name.strip(), "email": email.strip().lower(), "target_band": target_band}}


def login_user(email: str, password: str) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email.strip().lower(),)).fetchone()
        if not row or not _verify_password(password, row["password_hash"]):
            return None
        token = secrets.token_urlsafe(32)
        now = datetime.datetime.utcnow().isoformat()
        conn.execute("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)", (token, row["id"], now))
    return {
        "token": token,
        "user": {"id": row["id"], "name": row["name"], "email": row["email"], "target_band": row["target_band"]},
    }


def get_user_by_token(token: Optional[str]) -> Optional[Dict[str, Any]]:
    if not token:
        return None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT u.id, u.name, u.email, u.target_band FROM sessions s JOIN users u ON s.user_id = u.id WHERE s.token = ?",
            (token,),
        ).fetchone()
    return dict(row) if row else None


def save_attempt(user_id: int, module: str, title: str, band: float) -> None:
    now = datetime.datetime.utcnow().strftime("%Y-%m-%d %H:%M")
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO attempts (user_id, module, title, band, created_at) VALUES (?, ?, ?, ?, ?)",
            (user_id, module, title, float(band), now),
        )


def list_attempts(user_id: int, limit: int = 30) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT module, title, band, created_at AS date FROM attempts WHERE user_id = ? ORDER BY id DESC LIMIT ?",
            (user_id, limit),
        ).fetchall()
    return [dict(r) for r in rows]


def check_and_increment_quota(usage_key: str, limit: int) -> int:
    today = datetime.date.today().isoformat()
    with get_conn() as conn:
        row = conn.execute(
            "SELECT count FROM daily_usage WHERE usage_key = ? AND usage_date = ?",
            (usage_key, today),
        ).fetchone()
        current = row["count"] if row else 0
        if current >= limit:
            return -1
        conn.execute(
            "INSERT INTO daily_usage (usage_key, usage_date, count) VALUES (?, ?, 1) "
            "ON CONFLICT(usage_key, usage_date) DO UPDATE SET count = count + 1",
            (usage_key, today),
        )
        return limit - (current + 1)


def get_remaining_quota(usage_key: str, limit: int) -> int:
    today = datetime.date.today().isoformat()
    with get_conn() as conn:
        row = conn.execute(
            "SELECT count FROM daily_usage WHERE usage_key = ? AND usage_date = ?",
            (usage_key, today),
        ).fetchone()
        current = row["count"] if row else 0
    return max(0, limit - current)


# --- Coach Sessions & Persistent User Memory ---
def create_coach_session(user_key: str, title: str = "Yangi suhbat") -> int:
    now = datetime.datetime.utcnow().strftime("%Y-%m-%d %H:%M")
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO coach_sessions (user_key, title, created_at) VALUES (?, ?, ?)",
            (user_key, title[:60], now),
        )
        return int(cur.lastrowid)


def list_coach_sessions(user_key: str, limit: int = 25) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, title, created_at FROM coach_sessions WHERE user_key = ? ORDER BY id DESC LIMIT ?",
            (user_key, limit),
        ).fetchall()
    return [dict(r) for r in rows]


def add_coach_message(session_id: int, role: str, content: str, emotion: str = "neutral") -> None:
    now = datetime.datetime.utcnow().strftime("%Y-%m-%d %H:%M")
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO coach_messages (session_id, role, content, emotion, created_at) VALUES (?, ?, ?, ?, ?)",
            (session_id, role, content, emotion, now),
        )
        if role == "user":
            cnt = conn.execute("SELECT COUNT(*) AS c FROM coach_messages WHERE session_id = ?", (session_id,)).fetchone()["c"]
            if cnt <= 2:
                conn.execute("UPDATE coach_sessions SET title = ? WHERE id = ?", (content.strip()[:42], session_id))


def get_coach_messages(session_id: int) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT role, content, emotion, created_at FROM coach_messages WHERE session_id = ? ORDER BY id ASC",
            (session_id,),
        ).fetchall()
    return [dict(r) for r in rows]


def rename_coach_session(session_id: int, title: str) -> None:
    with get_conn() as conn:
        conn.execute("UPDATE coach_sessions SET title = ? WHERE id = ?", (title.strip()[:60], session_id))


def delete_coach_session(session_id: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM coach_messages WHERE session_id = ?", (session_id,))
        conn.execute("DELETE FROM coach_sessions WHERE id = ?", (session_id,))


def get_user_memory(user_key: str, limit: int = 20) -> List[str]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT fact FROM user_memory WHERE user_key = ? ORDER BY id DESC LIMIT ?",
            (user_key, limit),
        ).fetchall()
    return [r["fact"] for r in rows]


def add_user_memory(user_key: str, fact: str) -> None:
    fact = fact.strip()
    if not fact:
        return
    now = datetime.datetime.utcnow().strftime("%Y-%m-%d %H:%M")
    with get_conn() as conn:
        exists = conn.execute(
            "SELECT 1 FROM user_memory WHERE user_key = ? AND fact = ?",
            (user_key, fact),
        ).fetchone()
        if not exists:
            conn.execute(
                "INSERT INTO user_memory (user_key, fact, created_at) VALUES (?, ?, ?)",
                (user_key, fact[:200], now),
            )


# --- Admin & Peer-to-Peer Student Chat ---
def list_all_users_admin() -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT u.id, u.name, u.email, COALESCE(u.level, 'B2') AS level, u.target_band, u.created_at,
                   (SELECT COUNT(*) FROM attempts a WHERE a.user_id = u.id) AS attempts_count
            FROM users u ORDER BY u.id DESC
            """
        ).fetchall()
    return [dict(r) for r in rows]


def list_peer_students(exclude_user_id: int) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, name, COALESCE(level, 'B2') AS level, target_band FROM users WHERE id != ? ORDER BY id DESC",
            (exclude_user_id,),
        ).fetchall()
    return [dict(r) for r in rows]


def send_peer_message(sender_id: int, receiver_id: int, message: str) -> None:
    now = datetime.datetime.utcnow().strftime("%Y-%m-%d %H:%M")
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO peer_messages (sender_id, receiver_id, message, created_at) VALUES (?, ?, ?, ?)",
            (sender_id, receiver_id, message.strip()[:1000], now),
        )


def get_peer_messages(user_id: int, peer_id: int) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT sender_id, receiver_id, message, created_at
            FROM peer_messages
            WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
            ORDER BY id ASC LIMIT 100
            """,
            (user_id, peer_id, peer_id, user_id),
        ).fetchall()
    return [dict(r) for r in rows]
