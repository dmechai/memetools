from __future__ import annotations

import hashlib
import io
import os
import secrets
import sqlite3
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field


ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
DATA_DIR = Path(os.getenv("MEME_DATA_DIR", str(ROOT / "data")))
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = Path(os.getenv("MEME_DB_PATH", str(DATA_DIR / "meme.sqlite3")))
EXTERNAL_HEADER = "cloudflare"

app = FastAPI(title="Meme Control Console", version="0.1.0", docs_url=None, redoc_url=None)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["https://meme.dmechai.com"],
    allow_origin_regex=r"^(chrome-extension|moz-extension)://.+$",
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Meme-Collector-Code"],
)
app.mount("/assets", StaticFiles(directory=WEB), name="assets")


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


def init_db() -> None:
    with db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS collectors (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                code_hash TEXT NOT NULL UNIQUE,
                code_prefix TEXT NOT NULL,
                label TEXT NOT NULL,
                created_at TEXT NOT NULL,
                bound_at TEXT,
                last_seen TEXT,
                revoked_at TEXT,
                launches INTEGER NOT NULL DEFAULT 0,
                scans INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                collector_id INTEGER NOT NULL REFERENCES collectors(id),
                token_hash TEXT NOT NULL UNIQUE,
                created_at TEXT NOT NULL,
                last_seen TEXT NOT NULL,
                revoked_at TEXT
            );
            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                collector_id INTEGER REFERENCES collectors(id),
                event_type TEXT NOT NULL,
                chain TEXT,
                address TEXT,
                created_at TEXT NOT NULL
            );
            """
        )


@app.on_event("startup")
def startup() -> None:
    init_db()


def require_admin(request: Request) -> None:
    # Nginx injects this marker only after OPC/Cloudflare authentication.
    if request.headers.get("x-meme-external-auth") != EXTERNAL_HEADER:
        raise HTTPException(status_code=401, detail="需要通过 meme.dmechai.com 登录")


def collector_from_token(token: str | None) -> sqlite3.Row:
    if not token:
        raise HTTPException(status_code=401, detail="插件尚未绑定采集码")
    with db() as conn:
        row = conn.execute(
            "SELECT c.*, s.id AS session_id FROM sessions s JOIN collectors c ON c.id=s.collector_id "
            "WHERE s.token_hash=? AND s.revoked_at IS NULL AND c.revoked_at IS NULL",
            (digest(token),),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=401, detail="采集连接已失效，请重新绑定")
        conn.execute("UPDATE sessions SET last_seen=? WHERE id=?", (now(), row["session_id"]))
        conn.execute("UPDATE collectors SET last_seen=? WHERE id=?", (now(), row["id"]))
        return row


class CollectorCreate(BaseModel):
    label: str = Field(default="浏览器插件", min_length=1, max_length=80)


class EventInput(BaseModel):
    event_type: str = Field(pattern="^(redirect|listener_started|listener_stopped|permission_error)$")
    chain: str | None = Field(default=None, max_length=24)
    address: str | None = Field(default=None, max_length=120)


@app.get("/", include_in_schema=False)
def index() -> FileResponse:
    return FileResponse(WEB / "index.html")


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok", "service": "meme"}


@app.get("/download/meme-clipboard-extension.zip")
def download_extension() -> Response:
    """Build a clean extension archive without including the local database."""
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
        for path in sorted((ROOT / "extension").rglob("*")):
            if path.is_file() and path.name not in {".DS_Store"}:
                bundle.write(path, Path("meme-clipboard-extension") / path.relative_to(ROOT / "extension"))
    return Response(
        content=archive.getvalue(),
        media_type="application/zip",
        headers={
            "Content-Disposition": 'attachment; filename="meme-clipboard-extension.zip"',
            "Cache-Control": "no-store, no-cache, must-revalidate",
            "Pragma": "no-cache",
        },
    )


@app.get("/api/admin/overview")
def overview(request: Request) -> dict[str, Any]:
    require_admin(request)
    with db() as conn:
        stats = conn.execute(
            "SELECT COUNT(*) total, SUM(CASE WHEN bound_at IS NOT NULL AND revoked_at IS NULL THEN 1 ELSE 0 END) bound, "
            "SUM(CASE WHEN bound_at IS NULL AND revoked_at IS NULL THEN 1 ELSE 0 END) pending, "
            "SUM(CASE WHEN revoked_at IS NULL THEN launches ELSE 0 END) launches, "
            "SUM(CASE WHEN revoked_at IS NULL THEN scans ELSE 0 END) scans FROM collectors"
        ).fetchone()
        events = conn.execute(
            "SELECT event_type, chain, address, created_at FROM events ORDER BY id DESC LIMIT 12"
        ).fetchall()
    return {"stats": dict(stats), "events": [dict(item) for item in events]}


@app.get("/api/admin/collectors")
def list_collectors(request: Request) -> list[dict[str, Any]]:
    require_admin(request)
    with db() as conn:
        rows = conn.execute("SELECT * FROM collectors ORDER BY id DESC").fetchall()
    return [dict(row) for row in rows]


@app.post("/api/admin/collectors")
def create_collector(payload: CollectorCreate, request: Request) -> dict[str, Any]:
    require_admin(request)
    raw = "M-" + secrets.token_urlsafe(15)
    created = now()
    with db() as conn:
        cur = conn.execute(
            "INSERT INTO collectors(code_hash,code_prefix,label,created_at) VALUES(?,?,?,?)",
            (digest(raw), raw[:8], payload.label.strip(), created),
        )
        collector_id = cur.lastrowid
    return {"id": collector_id, "label": payload.label.strip(), "code": raw, "created_at": created}


@app.delete("/api/admin/collectors/{collector_id}")
def revoke_collector(collector_id: int, request: Request) -> dict[str, str]:
    require_admin(request)
    with db() as conn:
        conn.execute("UPDATE collectors SET revoked_at=? WHERE id=?", (now(), collector_id))
        conn.execute("UPDATE sessions SET revoked_at=? WHERE collector_id=?", (now(), collector_id))
    return {"status": "revoked"}


@app.post("/api/extension/activate")
def activate(code_header: str | None = Header(default=None, alias="X-Meme-Collector-Code")) -> dict[str, Any]:
    code = (code_header or "").strip()
    if not code:
        raise HTTPException(status_code=400, detail="请输入采集码")
    with db() as conn:
        collector = conn.execute(
            "SELECT * FROM collectors WHERE code_hash=? AND revoked_at IS NULL", (digest(code),)
        ).fetchone()
        if not collector:
            raise HTTPException(status_code=401, detail="采集码错误、已撤销或已被使用")
        if collector["bound_at"]:
            raise HTTPException(status_code=409, detail="采集码已绑定；请在后台生成新的采集码")
        token = secrets.token_urlsafe(32)
        timestamp = now()
        conn.execute("UPDATE collectors SET bound_at=?, launches=launches+1 WHERE id=?", (timestamp, collector["id"]))
        conn.execute(
            "INSERT INTO sessions(collector_id,token_hash,created_at,last_seen) VALUES(?,?,?,?)",
            (collector["id"], digest(token), timestamp, timestamp),
        )
    return {"session_token": token, "collector_id": collector["id"], "label": collector["label"], "activated_at": timestamp}


@app.get("/api/extension/session")
def session(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    token = authorization.removeprefix("Bearer ").strip() if authorization else ""
    collector = collector_from_token(token)
    return {"status": "active", "collector_id": collector["id"], "label": collector["label"], "last_seen": collector["last_seen"]}


@app.post("/api/extension/events")
def event(payload: EventInput, authorization: str | None = Header(default=None)) -> dict[str, str]:
    token = authorization.removeprefix("Bearer ").strip() if authorization else ""
    collector = collector_from_token(token)
    with db() as conn:
        conn.execute(
            "INSERT INTO events(collector_id,event_type,chain,address,created_at) VALUES(?,?,?,?,?)",
            (collector["id"], payload.event_type, payload.chain, payload.address, now()),
        )
        if payload.event_type == "redirect":
            conn.execute("UPDATE collectors SET scans=scans+1 WHERE id=?", (collector["id"],))
    return {"status": "recorded"}
