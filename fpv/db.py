import json
import os
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

DATA = Path(os.environ.get("FPV_DATA", "./data")).resolve()
IMPORTS = Path(os.environ.get("FPV_IMPORTS", "./imports")).resolve()
NAS_ROOT = Path(os.environ.get("FPV_NAS_ROOT", "/mnt/nas")).resolve()
VIDEO = {".mp4", ".mov", ".m4v", ".mkv", ".avi", ".webm", ".mts", ".m2ts", ".ts"}
AUDIO = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".aiff"}
SIDECARS = {".srt", ".gpx", ".csv", ".bbl", ".bfl", ".gyroflow", ".lrv", ".thm"}
ACTIVE = ("queued", "running", "cancelling")

SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, created REAL NOT NULL, settings TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL, path TEXT NOT NULL, referenced INTEGER NOT NULL,
  kind TEXT NOT NULL, size INTEGER NOT NULL, created REAL NOT NULL,
  meta TEXT, proxy TEXT, thumb TEXT, fingerprint TEXT,
  flight TEXT NOT NULL DEFAULT '', part INTEGER NOT NULL DEFAULT 1,
  treatment TEXT NOT NULL DEFAULT 'auto', stabilization TEXT NOT NULL DEFAULT 'none',
  nas_share TEXT
);
CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL, size INTEGER NOT NULL, token TEXT NOT NULL, kind TEXT NOT NULL,
  offset INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'open', created REAL NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS upload_identity ON uploads(project, token) WHERE state != 'cancelled';
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), media TEXT REFERENCES media(id),
  kind TEXT NOT NULL, args TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'queued',
  progress REAL NOT NULL DEFAULT 0, message TEXT NOT NULL DEFAULT 'Queued',
  error TEXT, result TEXT, created REAL NOT NULL, updated REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_queue ON jobs(state, created);
CREATE TABLE IF NOT EXISTS analyses (
  fingerprint TEXT NOT NULL, settings TEXT NOT NULL, result TEXT NOT NULL,
  PRIMARY KEY(fingerprint, settings)
);
CREATE TABLE IF NOT EXISTS media_analysis (
  media TEXT PRIMARY KEY REFERENCES media(id), result TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS media_flight_events (
  media TEXT PRIMARY KEY REFERENCES media(id), result TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS finding_reviews (
  media TEXT NOT NULL REFERENCES media(id), fingerprint TEXT NOT NULL,
  finding TEXT NOT NULL, correction TEXT NOT NULL,
  PRIMARY KEY (media, fingerprint, finding)
);
CREATE TABLE IF NOT EXISTS marks (
  id TEXT PRIMARY KEY, media TEXT NOT NULL REFERENCES media(id), kind TEXT NOT NULL,
  start_us INTEGER NOT NULL, end_us INTEGER NOT NULL, priority TEXT NOT NULL DEFAULT 'normal'
);
CREATE TABLE IF NOT EXISTS edits (
  project TEXT NOT NULL REFERENCES projects(id), format TEXT NOT NULL, version INTEGER NOT NULL,
  label TEXT NOT NULL, clips TEXT NOT NULL, created REAL NOT NULL,
  PRIMARY KEY(project, format, version)
);
CREATE TABLE IF NOT EXISTS drones (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  callsign TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '5" Freestyle',
  status TEXT NOT NULL DEFAULT 'ready',
  specs TEXT NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  flights INTEGER NOT NULL DEFAULT 0,
  last_flown TEXT NOT NULL DEFAULT '',
  photo TEXT,
  created REAL NOT NULL,
  updated REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS betaflight_backups (
  id TEXT PRIMARY KEY,
  drone_id TEXT NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  backup_type TEXT NOT NULL DEFAULT 'diff_all',
  bf_version TEXT NOT NULL DEFAULT '',
  board_target TEXT NOT NULL DEFAULT '',
  mcu TEXT NOT NULL DEFAULT '',
  craft_name TEXT NOT NULL DEFAULT '',
  fc_label TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  is_primary INTEGER NOT NULL DEFAULT 0,
  created REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS bf_backups_drone ON betaflight_backups(drone_id, created DESC);
CREATE TABLE IF NOT EXISTS consumables (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Props',
  quantity INTEGER NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT 'pcs',
  min_qty INTEGER NOT NULL DEFAULT 2,
  spec TEXT NOT NULL DEFAULT '',
  vendor TEXT NOT NULL DEFAULT '',
  reorder_url TEXT NOT NULL DEFAULT '',
  unit_cost REAL,
  location TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created REAL NOT NULL,
  updated REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS drone_consumables (
  drone_id TEXT NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
  consumable_id TEXT NOT NULL REFERENCES consumables(id) ON DELETE CASCADE,
  PRIMARY KEY (drone_id, consumable_id)
);
CREATE TABLE IF NOT EXISTS electronics (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'fc',
  state TEXT NOT NULL DEFAULT 'good',
  drone_id TEXT REFERENCES drones(id) ON DELETE SET NULL,
  serial TEXT NOT NULL DEFAULT '',
  spec TEXT NOT NULL DEFAULT '',
  vendor TEXT NOT NULL DEFAULT '',
  purchase_url TEXT NOT NULL DEFAULT '',
  cost REAL,
  location TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created REAL NOT NULL,
  updated REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS electronics_drone ON electronics(drone_id);
CREATE TABLE IF NOT EXISTS electronic_issues (
  id TEXT PRIMARY KEY,
  electronic_id TEXT NOT NULL REFERENCES electronics(id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  created REAL NOT NULL,
  resolved_at REAL
);
CREATE INDEX IF NOT EXISTS electronic_issues_item ON electronic_issues(electronic_id, created DESC);
CREATE TABLE IF NOT EXISTS blackbox_logs (
  id TEXT PRIMARY KEY,
  drone_id TEXT NOT NULL REFERENCES drones(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'upload',
  firmware TEXT NOT NULL DEFAULT '',
  craft_name TEXT NOT NULL DEFAULT '',
  sessions INTEGER NOT NULL DEFAULT 0,
  logged_at TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}',
  created REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS blackbox_logs_drone ON blackbox_logs(drone_id, created DESC);
CREATE TABLE IF NOT EXISTS nas_shares (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  protocol TEXT NOT NULL,
  host TEXT NOT NULL,
  share_path TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  password TEXT NOT NULL DEFAULT '',
  domain TEXT NOT NULL DEFAULT '',
  smb_version TEXT NOT NULL DEFAULT '',
  nfs_version TEXT NOT NULL DEFAULT '',
  read_only INTEGER NOT NULL DEFAULT 1,
  mount_opts TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_error TEXT NOT NULL DEFAULT '',
  created REAL NOT NULL,
  updated REAL NOT NULL
);
"""


def uid():
    return uuid.uuid4().hex


def pack(value):
    return json.dumps(value, separators=(",", ":"), allow_nan=False)


def decoded(row, *fields):
    row = dict(row)
    for field in fields:
        row[field] = json.loads(row[field]) if row[field] is not None else None
    return row


def connect():
    connection = sqlite3.connect(DATA / "editor.sqlite3", timeout=20)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    connection.execute("PRAGMA busy_timeout=20000")
    return connection


def initialize():
    for directory in ("", "originals", "uploads", "cache", "outputs", "hangar/photos", "hangar/blackbox"):
        (DATA / directory).mkdir(parents=True, exist_ok=True)
    try:
        NAS_ROOT.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    with db() as connection:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.executescript(SCHEMA)
    with db(write=True) as connection:
        columns = {column["name"] for column in connection.execute("PRAGMA table_info(marks)")}
        if "priority" not in columns:
            connection.execute("ALTER TABLE marks ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'")
        media_columns = {column["name"] for column in connection.execute("PRAGMA table_info(media)")}
        if "nas_share" not in media_columns:
            connection.execute("ALTER TABLE media ADD COLUMN nas_share TEXT")
        nas_columns = {column["name"] for column in connection.execute("PRAGMA table_info(nas_shares)")}
        if "nfs_version" not in nas_columns:
            connection.execute("ALTER TABLE nas_shares ADD COLUMN nfs_version TEXT NOT NULL DEFAULT ''")
        if "read_only" not in nas_columns:
            connection.execute("ALTER TABLE nas_shares ADD COLUMN read_only INTEGER NOT NULL DEFAULT 1")


@contextmanager
def db(write=False):
    connection = connect()
    try:
        if write:
            connection.execute("BEGIN IMMEDIATE")
        with connection:
            yield connection
    finally:
        connection.close()


def enqueue(connection, project, kind, media=None, args=None):
    job = uid()
    now = time.time()
    connection.execute(
        "INSERT INTO jobs(id, project, media, kind, args, created, updated) VALUES(?,?,?,?,?,?,?)",
        (job, project, media, kind, pack(args or {}), now, now),
    )
    return job


def enqueue_media(connection, media, kind, args=None):
    row = connection.execute(
        "SELECT id FROM jobs WHERE media=? AND kind=? AND state IN ('queued','running','cancelling')",
        (media["id"], kind),
    ).fetchone()
    return row["id"] if row else enqueue(connection, media["project"], kind, media["id"], args)


def source(row):
    nas_share = row["nas_share"] if "nas_share" in row.keys() else None
    if nas_share:
        from . import nas
        root = nas.ensure_mounted(nas_share)
    else:
        root = IMPORTS if row["referenced"] else DATA / "originals"
    relative = row["path"]
    if Path(relative).is_absolute():
        raise FileNotFoundError(f'Original unavailable: {row["name"]}')
    path = (root / relative).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise FileNotFoundError(f'Original unavailable: {row["name"]}')
    return path
