import hashlib
import json
import os
import re
import time
from datetime import date, datetime
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import Field

from . import edit
from .db import DATA, db, decoded, pack, uid

router = APIRouter(prefix="/api", tags=["hangar"])

DroneStatus = Literal["ready", "maintenance", "grounded", "retired"]
BackupType = Literal["diff_all", "diff", "dump_all", "dump", "custom"]
BlackboxSource = Literal["usb_msp", "upload"]
ElectronicKind = Literal["fc", "vtx", "camera", "esc", "receiver", "gps", "other"]
ElectronicState = Literal["good", "issue", "faulty", "retired"]

MAX_PHOTO_BYTES = 10 * 1024 * 1024
MAX_BACKUP_BYTES = 4 * 1024 * 1024
MAX_BLACKBOX_BYTES = 256 * 1024 * 1024
BLACKBOX_MARKER = b"H Product:Blackbox flight data recorder"

PORTABLE_SKIP_PREFIXES = (
    "board_name ",
    "manufacturer_id ",
    "mcu_id ",
    "signature",
    "resource ",
    "timer ",
    "dma ",
    "mixer ",
    "mmix ",
    "smix ",
)

PORTABLE_SKIP_SET_KEYS = {
    "gyro_1_bustype",
    "gyro_1_spibus",
    "gyro_1_i2cbus",
    "gyro_1_i2c_address",
    "gyro_1_sensor_align",
    "gyro_1_align_roll",
    "gyro_1_align_pitch",
    "gyro_1_align_yaw",
    "gyro_2_bustype",
    "gyro_2_spibus",
    "gyro_2_sensor_align",
    "gyro_2_align_roll",
    "gyro_2_align_pitch",
    "gyro_2_align_yaw",
    "align_board_roll",
    "align_board_pitch",
    "align_board_yaw",
    "baro_bustype",
    "baro_spi_device",
    "baro_i2c_device",
    "baro_i2c_address",
    "mag_bustype",
    "mag_spi_device",
    "mag_i2c_device",
    "mag_i2c_address",
    "flash_spi_bus",
    "max7456_spi_bus",
    "sdcard_mode",
    "sdcard_spi_bus",
    "sdcard_dma",
    "blackbox_device",
    "adc_device",
    "system_hse_mhz",
    "pinio_config",
    "pinio_box",
    "current_meter",
    "battery_meter",
    "ibata_scale",
    "ibata_offset",
    "vbat_scale",
}


class DroneSpecs(edit.Model):
    frame: str = Field(default="", max_length=120)
    fc: str = Field(default="", max_length=120)
    fc_target: str = Field(default="", max_length=80)
    esc: str = Field(default="", max_length=120)
    motors: str = Field(default="", max_length=120)
    vtx: str = Field(default="", max_length=120)
    camera: str = Field(default="", max_length=120)
    receiver: str = Field(default="", max_length=120)
    battery_spec: str = Field(default="", max_length=120)
    prop_size: str = Field(default="", max_length=80)
    weight_g: int | None = Field(default=None, ge=0, le=50000)


class DronePayload(edit.Model):
    name: str = Field(min_length=1, max_length=100)
    callsign: str = Field(default="", max_length=32)
    category: str = Field(default='5" Freestyle', max_length=60)
    status: DroneStatus = "ready"
    specs: DroneSpecs = Field(default_factory=DroneSpecs)
    notes: str = Field(default="", max_length=4000)
    flights: int = Field(default=0, ge=0, le=100000)
    last_flown: str = Field(default="", max_length=32)
    consumable_ids: list[str] | None = None


class BackupCreate(edit.Model):
    label: str = Field(default="", max_length=120)
    fc_label: str = Field(default="", max_length=120)
    notes: str = Field(default="", max_length=2000)
    content: str = Field(min_length=1, max_length=MAX_BACKUP_BYTES)
    is_primary: bool = False


class BackupPatch(edit.Model):
    label: str | None = Field(default=None, min_length=1, max_length=120)
    fc_label: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=2000)
    is_primary: bool | None = None


class ConsumablePayload(edit.Model):
    name: str = Field(min_length=1, max_length=120)
    category: str = Field(default="Props", max_length=60)
    quantity: int = Field(default=0, ge=0, le=100000)
    unit: str = Field(default="pcs", max_length=24)
    min_qty: int = Field(default=2, ge=0, le=100000)
    spec: str = Field(default="", max_length=160)
    vendor: str = Field(default="", max_length=120)
    reorder_url: str = Field(default="", max_length=500)
    unit_cost: float | None = Field(default=None, ge=0, le=1000000)
    location: str = Field(default="", max_length=120)
    notes: str = Field(default="", max_length=2000)
    drone_ids: list[str] = Field(default_factory=list)


class StockAdjust(edit.Model):
    delta: int | None = Field(default=None, ge=-10000, le=10000)
    quantity: int | None = Field(default=None, ge=0, le=100000)


class ElectronicPayload(edit.Model):
    name: str = Field(min_length=1, max_length=120)
    kind: ElectronicKind = "fc"
    state: ElectronicState = "good"
    drone_id: str | None = None
    serial: str = Field(default="", max_length=64)
    spec: str = Field(default="", max_length=160)
    vendor: str = Field(default="", max_length=120)
    purchase_url: str = Field(default="", max_length=500)
    cost: float | None = Field(default=None, ge=0, le=1000000)
    location: str = Field(default="", max_length=120)
    notes: str = Field(default="", max_length=2000)


class ElectronicPatch(edit.Model):
    state: ElectronicState | None = None
    drone_id: str | None = None
    location: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=2000)


class ElectronicIssueCreate(edit.Model):
    summary: str = Field(min_length=1, max_length=500)
    state: ElectronicState | None = None


class ElectronicIssuePatch(edit.Model):
    summary: str | None = Field(default=None, min_length=1, max_length=500)
    resolved: bool | None = None
    state: ElectronicState | None = None


class DroneElectronicsSync(edit.Model):
    electronic_ids: list[str] = Field(default_factory=list)


class BlackboxPatch(edit.Model):
    filename: str | None = Field(default=None, min_length=1, max_length=180)
    notes: str | None = Field(default=None, max_length=2000)


def parse_blackbox_headers(path: Path) -> dict:
    """Fast streaming scan of a Betaflight .bbl/.bfl log to count sessions and extract H-header metadata."""
    sessions = 0
    firmware = ""
    craft_name = ""
    logged_at = ""
    meta: dict[str, str] = {}
    first_header_block = b""
    tail = b""
    chunk_size = 2 * 1024 * 1024

    with path.open("rb") as handle:
        while True:
            chunk = handle.read(chunk_size)
            if not chunk:
                break
            window = tail + chunk
            pos = 0
            while True:
                idx = window.find(BLACKBOX_MARKER, pos)
                if idx == -1:
                    break
                sessions += 1
                if not first_header_block:
                    first_header_block = window[idx : idx + 16384]
                pos = idx + len(BLACKBOX_MARKER)
            tail = window[-(len(BLACKBOX_MARKER) - 1) :] if len(window) >= len(BLACKBOX_MARKER) else window

    if first_header_block:
        for raw_line in first_header_block.splitlines():
            if not raw_line.startswith(b"H "):
                if meta:
                    break
                continue
            try:
                line = raw_line[2:].decode("utf-8", errors="ignore").strip()
            except Exception:
                continue
            if ":" not in line:
                continue
            key, val = line.split(":", 1)
            key = key.strip()
            val = val.strip()
            lower = key.lower()
            if lower == "firmware revision" and not firmware:
                firmware = val
            elif lower == "craft name" and not craft_name:
                craft_name = val
            elif lower == "log start datetime" and not logged_at and not val.startswith("0000-00-00"):
                logged_at = val
            elif lower in ("firmware type", "looptime", "gyro_sync_denom", "debug_mode", "dshot_bidir"):
                meta[lower] = val

    return {
        "sessions": sessions,
        "firmware": firmware[:160],
        "craft_name": craft_name[:120],
        "logged_at": logged_at[:64],
        "meta": meta,
    }


def _public_blackbox(row) -> dict:
    item = decoded(row, "meta")
    item.pop("stored_path", None)
    item["download_url"] = f'/api/hangar/blackbox/{item["id"]}/download'
    return item


def parse_betaflight(content: str) -> dict:
    text = content.replace("\r\n", "\n").replace("\r", "\n")
    lines = text.splitlines()
    backup_type: BackupType = "custom"
    bf_version = ""
    board_target = ""
    manufacturer_id = ""
    mcu = ""
    craft_name = ""
    sections: set[str] = set()
    command_count = 0
    pid_profiles: set[str] = set()
    rate_profiles: set[str] = set()

    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        lower = line.lower()
        if backup_type == "custom":
            if lower in ("# diff all", "diff all"):
                backup_type = "diff_all"
            elif lower in ("# diff", "diff"):
                backup_type = "diff"
            elif lower in ("# dump all", "dump all"):
                backup_type = "dump_all"
            elif lower in ("# dump", "dump"):
                backup_type = "dump"

        if not bf_version and line.startswith("#"):
            match = re.search(
                r"(?:Betaflight|INAV|EmuFlight)\s*/\s*([^\s(]+)(?:\s*\([^)]+\))?\s+([0-9]+\.[0-9]+[^\s]*)",
                line,
                re.I,
            )
            if match:
                mcu = match.group(1).strip()
                bf_version = match.group(2).strip()

        if not craft_name and line.startswith("#"):
            name_match = re.match(r"#\s*name:\s*(.+)$", line, re.I)
            if name_match:
                craft_name = name_match.group(1).strip()

        if line.startswith("#"):
            continue

        command_count += 1
        if lower.startswith("board_name "):
            board_target = line.split(None, 1)[1].strip()
            sections.add("board")
        elif lower.startswith("manufacturer_id "):
            manufacturer_id = line.split(None, 1)[1].strip()
        elif lower.startswith("resource "):
            sections.add("resources")
        elif lower.startswith("serial "):
            sections.add("ports")
        elif lower.startswith("feature "):
            sections.add("features")
        elif lower.startswith("aux "):
            sections.add("modes")
        elif lower.startswith("beeper "):
            sections.add("beeper")
        elif lower.startswith("vtxtable") or lower.startswith("vtx "):
            sections.add("vtx")
        elif lower.startswith("profile "):
            pid_profiles.add(line.split(None, 1)[1].strip())
            sections.add("pids")
        elif lower.startswith("rateprofile "):
            rate_profiles.add(line.split(None, 1)[1].strip())
            sections.add("rates")
        elif lower.startswith("set "):
            key_match = re.match(r"set\s+([a-z0-9_]+)\s*=\s*(.+)$", line, re.I)
            if key_match:
                key = key_match.group(1).lower()
                val = key_match.group(2).strip()
                if key in ("craft_name", "name") and not craft_name:
                    craft_name = val
                if key.startswith("osd_"):
                    sections.add("osd")
                elif key.startswith(("p_", "i_", "d_", "f_", "anti_gravity", "iterm_", "pid_", "ff_")):
                    sections.add("pids")
                elif key.startswith(("roll_", "pitch_", "yaw_", "rates_", "thr_")):
                    sections.add("rates")
                elif "filter" in key or "notch" in key or "lpf" in key or "rpm_" in key:
                    sections.add("filters")
                elif key.startswith("gps_"):
                    sections.add("gps")
                elif key.startswith("failsafe_"):
                    sections.add("failsafe")
                elif key.startswith("vtx_"):
                    sections.add("vtx")

    ordered_sections = [
        name
        for name in ("board", "resources", "ports", "features", "modes", "pids", "rates", "filters", "osd", "vtx", "gps", "failsafe", "beeper")
        if name in sections
    ]
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()[:10]
    portable_text, stripped = portable_cli(text)
    return {
        "backup_type": backup_type,
        "bf_version": bf_version,
        "board_target": board_target,
        "mcu": mcu,
        "craft_name": craft_name,
        "meta": {
            "manufacturer_id": manufacturer_id,
            "line_count": len(lines),
            "command_count": command_count,
            "sections": ordered_sections,
            "pid_profiles": sorted(pid_profiles),
            "rate_profiles": sorted(rate_profiles),
            "sha": digest,
            "portable_stripped": stripped,
            "portable_lines": len(portable_text.splitlines()),
        },
    }


def portable_cli(content: str) -> tuple[str, int]:
    """Strip board/pin-specific CLI directives so a tune can be restored onto a different FC."""
    text = content.replace("\r\n", "\n").replace("\r", "\n")
    kept = [
        "# FPV View — Portable FC Swap Restore",
        "# Hardware-specific directives (board_name, mcu_id, resource, timer, dma, gyro/board alignment, SPI/I2C buses) were omitted.",
        "# Verify UART ports, motor order/direction, and gyro alignment after pasting into Betaflight CLI.",
        "",
    ]
    stripped = 0
    for raw in text.splitlines():
        line = raw.strip()
        lower = line.lower()
        if not line:
            kept.append(raw)
            continue
        if any(lower.startswith(prefix) for prefix in PORTABLE_SKIP_PREFIXES):
            stripped += 1
            continue
        if lower.startswith("set "):
            match = re.match(r"set\s+([a-z0-9_]+)\s*=", lower)
            if match and match.group(1) in PORTABLE_SKIP_SET_KEYS:
                stripped += 1
                continue
        kept.append(raw)
    return "\n".join(kept).rstrip() + "\n", stripped


def _validate_url(url: str) -> str:
    clean = url.strip()
    if clean and not re.match(r"^https?://", clean, re.I):
        raise HTTPException(422, "Reorder link must start with http:// or https://")
    return clean


def _drone_row(connection, drone_id: str):
    row = connection.execute("SELECT * FROM drones WHERE id=?", (drone_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Drone not found")
    return row


def _backup_summary(row) -> dict:
    item = decoded(row, "meta")
    item.pop("content", None)
    item["is_primary"] = bool(item["is_primary"])
    return item


def _backup_full(row) -> dict:
    item = decoded(row, "meta")
    item["is_primary"] = bool(item["is_primary"])
    return item


def _public_drone(connection, row, include_backups: bool = False) -> dict:
    item = decoded(row, "specs")
    item["photo"] = f'/api/hangar/drones/{item["id"]}/photo?v={int(item["updated"] * 1000)}' if item["photo"] else None
    backups = list(
        connection.execute(
            """SELECT id, drone_id, label, backup_type, bf_version, board_target, mcu, craft_name,
                      fc_label, notes, meta, is_primary, created
               FROM betaflight_backups WHERE drone_id=? ORDER BY is_primary DESC, created DESC""",
            (item["id"],),
        )
    )
    summaries = [_backup_summary(b) for b in backups]
    item["backup_count"] = len(summaries)
    item["primary_backup"] = next((b for b in summaries if b["is_primary"]), summaries[0] if summaries else None)
    item["latest_backup"] = max(summaries, key=lambda b: b["created"], default=None)
    consumable_ids = [
        r["consumable_id"]
        for r in connection.execute("SELECT consumable_id FROM drone_consumables WHERE drone_id=?", (item["id"],))
    ]
    item["consumable_ids"] = consumable_ids
    item["consumable_count"] = len(consumable_ids)
    electronic_rows = list(
        connection.execute(
            """SELECT e.*, d.name AS drone_name
               FROM electronics e
               LEFT JOIN drones d ON d.id=e.drone_id
               WHERE e.drone_id=?
               ORDER BY CASE e.kind
                 WHEN 'fc' THEN 1
                 WHEN 'esc' THEN 2
                 WHEN 'vtx' THEN 3
                 WHEN 'camera' THEN 4
                 WHEN 'receiver' THEN 5
                 WHEN 'gps' THEN 6
                 ELSE 7
               END, e.name ASC""",
            (item["id"],),
        )
    )
    electronics = [_public_electronic(connection, r) for r in electronic_rows]
    item["electronic_ids"] = [e["id"] for e in electronics]
    item["electronic_count"] = len(electronics)
    item["electronic_issue_count"] = sum(
        1 for e in electronics if e["state"] != "good" or e["open_issue_count"] > 0
    )
    bb_rows = list(
        connection.execute(
            """SELECT id, drone_id, filename, size, sha256, source, firmware, craft_name,
                      sessions, logged_at, notes, meta, created
               FROM blackbox_logs WHERE drone_id=? ORDER BY created DESC""",
            (item["id"],),
        )
    )
    item["blackbox_count"] = len(bb_rows)
    if include_backups:
        item["backups"] = summaries
        item["blackbox_logs"] = [_public_blackbox(r) for r in bb_rows]
        item["electronics"] = electronics
    return item


def _public_electronic_issue(row) -> dict:
    item = dict(row)
    item["resolved"] = bool(item["resolved"])
    return item


def _public_electronic(connection, row) -> dict:
    item = dict(row)
    if "drone_name" not in item:
        drone_row = (
            connection.execute("SELECT name FROM drones WHERE id=?", (item["drone_id"],)).fetchone()
            if item["drone_id"]
            else None
        )
        item["drone_name"] = drone_row["name"] if drone_row else None
    issues = [
        _public_electronic_issue(r)
        for r in connection.execute(
            "SELECT * FROM electronic_issues WHERE electronic_id=? ORDER BY resolved ASC, created DESC",
            (item["id"],),
        )
    ]
    item["issues"] = issues
    item["open_issue_count"] = sum(1 for i in issues if not i["resolved"])
    return item


def _electronic_row(connection, electronic_id: str):
    row = connection.execute(
        """SELECT e.*, d.name AS drone_name
           FROM electronics e
           LEFT JOIN drones d ON d.id=e.drone_id
           WHERE e.id=?""",
        (electronic_id,),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Electronic piece not found")
    return row


def _resolve_optional_drone_id(connection, drone_id: str | None) -> str | None:
    clean = (drone_id or "").strip()
    if not clean:
        return None
    _drone_row(connection, clean)
    return clean


def _public_consumable(connection, row) -> dict:
    item = dict(row)
    item["drone_ids"] = [
        r["drone_id"]
        for r in connection.execute("SELECT drone_id FROM drone_consumables WHERE consumable_id=?", (item["id"],))
    ]
    item["low_stock"] = item["quantity"] <= item["min_qty"]
    return item


def _sync_drone_consumables(connection, drone_id: str, consumable_ids: list[str]):
    connection.execute("DELETE FROM drone_consumables WHERE drone_id=?", (drone_id,))
    valid = {
        r["id"] for r in connection.execute("SELECT id FROM consumables")
    }
    for cid in dict.fromkeys(consumable_ids):
        if cid in valid:
            connection.execute(
                "INSERT OR IGNORE INTO drone_consumables(drone_id, consumable_id) VALUES(?,?)",
                (drone_id, cid),
            )


def _sync_consumable_drones(connection, consumable_id: str, drone_ids: list[str]):
    connection.execute("DELETE FROM drone_consumables WHERE consumable_id=?", (consumable_id,))
    valid = {r["id"] for r in connection.execute("SELECT id FROM drones")}
    for did in dict.fromkeys(drone_ids):
        if did in valid:
            connection.execute(
                "INSERT OR IGNORE INTO drone_consumables(drone_id, consumable_id) VALUES(?,?)",
                (did, consumable_id),
            )


def _drone_default_consumables(drone_name: str, specs: DroneSpecs) -> list[dict]:
    motors_name = specs.motors.strip()
    return [
        {
            "name": motors_name[:120] if motors_name else f"{drone_name} Motors"[:120],
            "category": "Motors",
            "quantity": 0,
            "unit": "pcs",
            "min_qty": 1,
            "spec": "",
        },
    ]


def _drone_default_electronics(drone_name: str, specs: DroneSpecs) -> list[dict]:
    fc_name = specs.fc.strip()
    fc_target = specs.fc_target.strip()
    camera_name = specs.camera.strip()
    vtx_name = specs.vtx.strip()

    if fc_name:
        fc_label = fc_name[:120]
        fc_spec = fc_target[:160]
    elif fc_target:
        fc_label = fc_target[:120]
        fc_spec = ""
    else:
        fc_label = f"{drone_name} Flight Controller"[:120]
        fc_spec = ""

    pieces = [
        {
            "name": fc_label,
            "kind": "fc",
            "spec": fc_spec,
        },
        {
            "name": camera_name[:120] if camera_name else f"{drone_name} Camera"[:120],
            "kind": "camera",
            "spec": "",
        },
    ]
    if vtx_name:
        pieces.append({
            "name": vtx_name[:120],
            "kind": "vtx",
            "spec": "",
        })
    return pieces


def _ensure_drone_part_consumables(
    connection, drone_id: str, drone_name: str, specs: DroneSpecs, now: float
) -> list[str]:
    linked_ids: list[str] = []
    for item in _drone_default_consumables(drone_name, specs):
        existing = connection.execute(
            "SELECT id FROM consumables WHERE LOWER(TRIM(name))=LOWER(?) AND LOWER(TRIM(category))=LOWER(?) LIMIT 1",
            (item["name"], item["category"]),
        ).fetchone()
        if existing:
            cid = existing["id"]
        else:
            cid = uid()
            connection.execute(
                """INSERT INTO consumables(
                     id, name, category, quantity, unit, min_qty, spec, vendor, reorder_url, unit_cost, location, notes, created, updated
                   ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    cid,
                    item["name"],
                    item["category"],
                    item["quantity"],
                    item["unit"],
                    item["min_qty"],
                    item["spec"],
                    "",
                    "",
                    None,
                    "",
                    "",
                    now,
                    now,
                ),
            )
        connection.execute(
            "INSERT OR IGNORE INTO drone_consumables(drone_id, consumable_id) VALUES(?,?)",
            (drone_id, cid),
        )
        linked_ids.append(cid)
    return linked_ids


def _create_drone_electronics(
    connection, drone_id: str, drone_name: str, specs: DroneSpecs, now: float
) -> list[str]:
    created_ids: list[str] = []
    for piece in _drone_default_electronics(drone_name, specs):
        eid = uid()
        connection.execute(
            """INSERT INTO electronics(
                 id, name, kind, state, drone_id, serial, spec, vendor, purchase_url, cost, location, notes, created, updated
               ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                eid,
                piece["name"],
                piece["kind"],
                "good",
                drone_id,
                "",
                piece["spec"],
                "",
                "",
                None,
                "",
                "",
                now,
                now,
            ),
        )
        created_ids.append(eid)
    return created_ids


def _detect_image_ext(raw: bytes) -> tuple[str, str]:
    if raw.startswith(b"\xff\xd8\xff"):
        return ".jpg", "image/jpeg"
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png", "image/png"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return ".webp", "image/webp"
    raise HTTPException(422, "Upload a JPG, PNG, or WebP image")


@router.get("/overview")
def overview():
    with db() as connection:
        project_rows = list(connection.execute("SELECT * FROM projects ORDER BY created DESC"))
        projects = []
        active_jobs_total = 0
        for row in project_rows:
            settings = {"workflow": "auto", "flight_bookends": False, "drone_id": None, **json.loads(row["settings"])}
            media_count = connection.execute(
                "SELECT COUNT(*) AS n FROM media WHERE project=? AND kind='video'", (row["id"],)
            ).fetchone()["n"]
            active_jobs = connection.execute(
                "SELECT COUNT(*) AS n FROM jobs WHERE project=? AND state IN ('queued','running','cancelling')",
                (row["id"],),
            ).fetchone()["n"]
            active_jobs_total += active_jobs
            last_edit = connection.execute(
                "SELECT MAX(created) AS latest FROM edits WHERE project=?", (row["id"],)
            ).fetchone()["latest"]
            projects.append({
                "id": row["id"],
                "created": row["created"],
                "updated": last_edit or row["created"],
                "settings": settings,
                "video_count": media_count,
                "active_jobs": active_jobs,
            })

        drone_rows = list(connection.execute("SELECT * FROM drones ORDER BY updated DESC, created DESC"))
        drones = [_public_drone(connection, row) for row in drone_rows]
        fleet = {
            "total": len(drones),
            "ready": sum(1 for d in drones if d["status"] == "ready"),
            "maintenance": sum(1 for d in drones if d["status"] == "maintenance"),
            "grounded": sum(1 for d in drones if d["status"] == "grounded"),
            "retired": sum(1 for d in drones if d["status"] == "retired"),
            "without_backup": sum(1 for d in drones if d["status"] != "retired" and d["backup_count"] == 0),
        }

        recent_backups = [
            _backup_summary(row) | {"drone_name": row["drone_name"], "drone_status": row["drone_status"]}
            for row in connection.execute(
                """SELECT b.id, b.drone_id, b.label, b.backup_type, b.bf_version, b.board_target, b.mcu,
                          b.craft_name, b.fc_label, b.notes, b.meta, b.is_primary, b.created,
                          d.name AS drone_name, d.status AS drone_status
                   FROM betaflight_backups b
                   JOIN drones d ON d.id=b.drone_id
                   ORDER BY b.created DESC LIMIT 8"""
            )
        ]
        total_backups = connection.execute("SELECT COUNT(*) AS n FROM betaflight_backups").fetchone()["n"]

        consumable_rows = list(connection.execute("SELECT * FROM consumables ORDER BY (quantity <= min_qty) DESC, quantity ASC, name ASC"))
        consumables = [_public_consumable(connection, row) for row in consumable_rows]
        low_stock = [c for c in consumables if c["low_stock"]]
        total_value = round(sum((c["unit_cost"] or 0) * c["quantity"] for c in consumables), 2)

        electronic_rows = list(
            connection.execute(
                """SELECT e.*, d.name AS drone_name
                   FROM electronics e
                   LEFT JOIN drones d ON d.id=e.drone_id
                   ORDER BY CASE e.state
                     WHEN 'faulty' THEN 1
                     WHEN 'issue' THEN 2
                     WHEN 'good' THEN 3
                     ELSE 4
                   END, e.updated DESC"""
            )
        )
        electronics = [_public_electronic(connection, row) for row in electronic_rows]
        attention_electronics = [
            e for e in electronics if e["state"] != "good" or e["open_issue_count"] > 0
        ]

        return {
            "projects": projects,
            "active_jobs": active_jobs_total,
            "fleet": fleet,
            "drones": drones,
            "backups": {"total": total_backups, "recent": recent_backups},
            "consumables": {
                "total_skus": len(consumables),
                "total_units": sum(c["quantity"] for c in consumables),
                "low_stock_count": len(low_stock),
                "out_of_stock_count": sum(1 for c in consumables if c["quantity"] == 0),
                "total_value": total_value,
                "low_stock_items": low_stock[:8],
            },
            "electronics": {
                "total": len(electronics),
                "installed": sum(1 for e in electronics if e["drone_id"]),
                "spare": sum(1 for e in electronics if not e["drone_id"]),
                "working": sum(1 for e in electronics if e["state"] == "good"),
                "attention_count": len(attention_electronics),
                "attention_items": attention_electronics[:8],
            },
        }


@router.get("/hangar/drones")
def list_drones():
    with db() as connection:
        rows = connection.execute("SELECT * FROM drones ORDER BY updated DESC, created DESC").fetchall()
        return [_public_drone(connection, row) for row in rows]


@router.post("/hangar/drones", status_code=201)
def create_drone(value: DronePayload):
    name = value.name.strip()
    if not name:
        raise HTTPException(422, "Enter a drone name")
    now = time.time()
    drone_id = uid()
    with db(write=True) as connection:
        connection.execute(
            """INSERT INTO drones(id, name, callsign, category, status, specs, notes, flights, last_flown, photo, created, updated)
               VALUES(?,?,?,?,?,?,?,?,?,NULL,?,?)""",
            (
                drone_id,
                name,
                value.callsign.strip(),
                value.category.strip() or '5" Freestyle',
                value.status,
                pack(value.specs.model_dump()),
                value.notes.strip(),
                value.flights,
                value.last_flown.strip(),
                now,
                now,
            ),
        )
        if value.consumable_ids is not None:
            _sync_drone_consumables(connection, drone_id, value.consumable_ids)
        _ensure_drone_part_consumables(connection, drone_id, name, value.specs, now)
        _create_drone_electronics(connection, drone_id, name, value.specs, now)
        return _public_drone(connection, _drone_row(connection, drone_id), include_backups=True)


@router.get("/hangar/drones/{drone_id}")
def get_drone(drone_id: str):
    with db() as connection:
        return _public_drone(connection, _drone_row(connection, drone_id), include_backups=True)


@router.put("/hangar/drones/{drone_id}")
def update_drone(drone_id: str, value: DronePayload):
    name = value.name.strip()
    if not name:
        raise HTTPException(422, "Enter a drone name")
    now = time.time()
    with db(write=True) as connection:
        _drone_row(connection, drone_id)
        connection.execute(
            """UPDATE drones
               SET name=?, callsign=?, category=?, status=?, specs=?, notes=?, flights=?, last_flown=?, updated=?
               WHERE id=?""",
            (
                name,
                value.callsign.strip(),
                value.category.strip() or '5" Freestyle',
                value.status,
                pack(value.specs.model_dump()),
                value.notes.strip(),
                value.flights,
                value.last_flown.strip(),
                now,
                drone_id,
            ),
        )
        if value.consumable_ids is not None:
            _sync_drone_consumables(connection, drone_id, value.consumable_ids)
        return _public_drone(connection, _drone_row(connection, drone_id), include_backups=True)


@router.post("/hangar/drones/{drone_id}/flight")
def log_flight(drone_id: str):
    now = time.time()
    today = date.today().isoformat()
    with db(write=True) as connection:
        _drone_row(connection, drone_id)
        connection.execute(
            "UPDATE drones SET flights=flights+1, last_flown=?, updated=? WHERE id=?",
            (today, now, drone_id),
        )
        return _public_drone(connection, _drone_row(connection, drone_id), include_backups=True)


@router.delete("/hangar/drones/{drone_id}")
def delete_drone(drone_id: str):
    photo_rel = None
    bb_paths: list[str] = []
    with db(write=True) as connection:
        row = _drone_row(connection, drone_id)
        photo_rel = row["photo"]
        bb_paths = [
            r["stored_path"]
            for r in connection.execute("SELECT stored_path FROM blackbox_logs WHERE drone_id=?", (drone_id,))
        ]
        connection.execute("DELETE FROM drones WHERE id=?", (drone_id,))
        for proj in connection.execute("SELECT id, settings FROM projects").fetchall():
            cfg = json.loads(proj["settings"])
            if cfg.get("drone_id") == drone_id:
                cfg["drone_id"] = None
                connection.execute("UPDATE projects SET settings=? WHERE id=?", (pack(cfg), proj["id"]))
    if photo_rel:
        path = (DATA / photo_rel).resolve()
        if path.is_relative_to(DATA / "hangar" / "photos"):
            path.unlink(missing_ok=True)
    bb_root = (DATA / "hangar" / "blackbox").resolve()
    for rel in bb_paths:
        path = (DATA / rel).resolve()
        if path.is_relative_to(bb_root):
            path.unlink(missing_ok=True)
    return {"deleted": drone_id}


@router.post("/hangar/drones/{drone_id}/photo")
async def upload_photo(drone_id: str, request: Request):
    raw = bytearray()
    async for block in request.stream():
        if len(raw) + len(block) > MAX_PHOTO_BYTES:
            raise HTTPException(413, "Photo must be 10 MB or smaller")
        raw.extend(block)
    if not raw:
        raise HTTPException(422, "Empty image upload")
    ext, _ = _detect_image_ext(bytes(raw))
    rel = f"hangar/photos/{drone_id}{ext}"
    dest = DATA / rel
    old_photo = None
    with db(write=True) as connection:
        row = _drone_row(connection, drone_id)
        old_photo = row["photo"]
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(raw)
        connection.execute("UPDATE drones SET photo=?, updated=? WHERE id=?", (rel, time.time(), drone_id))
        result = _public_drone(connection, _drone_row(connection, drone_id), include_backups=True)
    if old_photo and old_photo != rel:
        old_path = (DATA / old_photo).resolve()
        if old_path.is_relative_to(DATA / "hangar" / "photos"):
            old_path.unlink(missing_ok=True)
    return result


@router.get("/hangar/drones/{drone_id}/photo")
def get_photo(drone_id: str):
    with db() as connection:
        row = _drone_row(connection, drone_id)
        if not row["photo"]:
            raise HTTPException(404, "No photo uploaded")
        path = (DATA / row["photo"]).resolve()
    if not path.is_relative_to(DATA / "hangar" / "photos") or not path.is_file():
        raise HTTPException(404, "Photo missing")
    media_type = {".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}.get(path.suffix.lower(), "image/jpeg")
    return FileResponse(path, media_type=media_type)


@router.delete("/hangar/drones/{drone_id}/photo")
def delete_photo(drone_id: str):
    old_photo = None
    with db(write=True) as connection:
        row = _drone_row(connection, drone_id)
        old_photo = row["photo"]
        connection.execute("UPDATE drones SET photo=NULL, updated=? WHERE id=?", (time.time(), drone_id))
        result = _public_drone(connection, _drone_row(connection, drone_id), include_backups=True)
    if old_photo:
        old_path = (DATA / old_photo).resolve()
        if old_path.is_relative_to(DATA / "hangar" / "photos"):
            old_path.unlink(missing_ok=True)
    return result


@router.post("/hangar/drones/{drone_id}/backups", status_code=201)
def create_backup(drone_id: str, value: BackupCreate):
    text = value.content.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        raise HTTPException(422, "Paste or upload a Betaflight CLI backup")
    parsed = parse_betaflight(text)
    now = time.time()
    backup_id = uid()
    default_label = value.label.strip()
    if not default_label:
        parts = [
            f"BF {parsed['bf_version']}" if parsed["bf_version"] else "Betaflight backup",
            parsed["board_target"] or parsed["backup_type"].replace("_", " "),
        ]
        default_label = " · ".join(p for p in parts if p)
    with db(write=True) as connection:
        drone = _drone_row(connection, drone_id)
        existing_count = connection.execute(
            "SELECT COUNT(*) AS n FROM betaflight_backups WHERE drone_id=?", (drone_id,)
        ).fetchone()["n"]
        make_primary = value.is_primary or existing_count == 0
        if make_primary:
            connection.execute("UPDATE betaflight_backups SET is_primary=0 WHERE drone_id=?", (drone_id,))
        specs = json.loads(drone["specs"])
        fc_label = value.fc_label.strip() or specs.get("fc", "")
        if parsed["board_target"] and not specs.get("fc_target"):
            specs["fc_target"] = parsed["board_target"]
            connection.execute("UPDATE drones SET specs=?, updated=? WHERE id=?", (pack(specs), now, drone_id))
        else:
            connection.execute("UPDATE drones SET updated=? WHERE id=?", (now, drone_id))
        connection.execute(
            """INSERT INTO betaflight_backups(
                 id, drone_id, label, backup_type, bf_version, board_target, mcu, craft_name,
                 fc_label, notes, content, meta, is_primary, created
               ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                backup_id,
                drone_id,
                default_label,
                parsed["backup_type"],
                parsed["bf_version"],
                parsed["board_target"],
                parsed["mcu"],
                parsed["craft_name"],
                fc_label,
                value.notes.strip(),
                text + "\n",
                pack(parsed["meta"]),
                1 if make_primary else 0,
                now,
            ),
        )
        row = connection.execute("SELECT * FROM betaflight_backups WHERE id=?", (backup_id,)).fetchone()
        return _backup_full(row)


@router.get("/hangar/backups/{backup_id}")
def get_backup(backup_id: str):
    with db() as connection:
        row = connection.execute("SELECT * FROM betaflight_backups WHERE id=?", (backup_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Backup not found")
        return _backup_full(row)


@router.patch("/hangar/backups/{backup_id}")
def patch_backup(backup_id: str, value: BackupPatch):
    with db(write=True) as connection:
        row = connection.execute("SELECT * FROM betaflight_backups WHERE id=?", (backup_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Backup not found")
        label = value.label.strip() if value.label is not None else row["label"]
        if not label:
            raise HTTPException(422, "Backup label cannot be empty")
        fc_label = value.fc_label.strip() if value.fc_label is not None else row["fc_label"]
        notes = value.notes.strip() if value.notes is not None else row["notes"]
        is_primary = row["is_primary"]
        if value.is_primary is True:
            connection.execute("UPDATE betaflight_backups SET is_primary=0 WHERE drone_id=?", (row["drone_id"],))
            is_primary = 1
        elif value.is_primary is False:
            is_primary = 0
        connection.execute(
            "UPDATE betaflight_backups SET label=?, fc_label=?, notes=?, is_primary=? WHERE id=?",
            (label, fc_label, notes, is_primary, backup_id),
        )
        connection.execute("UPDATE drones SET updated=? WHERE id=?", (time.time(), row["drone_id"]))
        updated = connection.execute("SELECT * FROM betaflight_backups WHERE id=?", (backup_id,)).fetchone()
        return _backup_full(updated)


@router.delete("/hangar/backups/{backup_id}")
def delete_backup(backup_id: str):
    with db(write=True) as connection:
        row = connection.execute("SELECT * FROM betaflight_backups WHERE id=?", (backup_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Backup not found")
        drone_id = row["drone_id"]
        was_primary = bool(row["is_primary"])
        connection.execute("DELETE FROM betaflight_backups WHERE id=?", (backup_id,))
        if was_primary:
            latest = connection.execute(
                "SELECT id FROM betaflight_backups WHERE drone_id=? ORDER BY created DESC LIMIT 1", (drone_id,)
            ).fetchone()
            if latest:
                connection.execute("UPDATE betaflight_backups SET is_primary=1 WHERE id=?", (latest["id"],))
        connection.execute("UPDATE drones SET updated=? WHERE id=?", (time.time(), drone_id))
    return {"deleted": backup_id}


@router.get("/hangar/backups/{backup_id}/download")
def download_backup(backup_id: str, mode: Literal["full", "portable"] = "full"):
    with db() as connection:
        row = connection.execute(
            """SELECT b.*, d.name AS drone_name
               FROM betaflight_backups b JOIN drones d ON d.id=b.drone_id
               WHERE b.id=?""",
            (backup_id,),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Backup not found")
    safe_drone = re.sub(r"[^A-Za-z0-9_-]+", "_", row["drone_name"]).strip("_") or "drone"
    parts = [safe_drone]
    if row["bf_version"]:
        parts.append(f"BF{row['bf_version']}")
    if row["board_target"]:
        parts.append(re.sub(r"[^A-Za-z0-9_-]+", "_", row["board_target"]))
    if mode == "portable":
        parts.append("portable")
    filename = "_".join(parts) + ".txt"
    body = portable_cli(row["content"])[0] if mode == "portable" else row["content"]
    return PlainTextResponse(
        body,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/hangar/consumables")
def list_consumables():
    with db() as connection:
        rows = connection.execute(
            "SELECT * FROM consumables ORDER BY (quantity <= min_qty) DESC, category ASC, name ASC"
        ).fetchall()
        return [_public_consumable(connection, row) for row in rows]


@router.post("/hangar/consumables", status_code=201)
def create_consumable(value: ConsumablePayload):
    name = value.name.strip()
    if not name:
        raise HTTPException(422, "Enter a consumable name")
    reorder_url = _validate_url(value.reorder_url)
    now = time.time()
    cid = uid()
    with db(write=True) as connection:
        connection.execute(
            """INSERT INTO consumables(
                 id, name, category, quantity, unit, min_qty, spec, vendor, reorder_url, unit_cost, location, notes, created, updated
               ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                cid,
                name,
                value.category.strip() or "Props",
                value.quantity,
                value.unit.strip() or "pcs",
                value.min_qty,
                value.spec.strip(),
                value.vendor.strip(),
                reorder_url,
                value.unit_cost,
                value.location.strip(),
                value.notes.strip(),
                now,
                now,
            ),
        )
        _sync_consumable_drones(connection, cid, value.drone_ids)
        row = connection.execute("SELECT * FROM consumables WHERE id=?", (cid,)).fetchone()
        return _public_consumable(connection, row)


@router.put("/hangar/consumables/{consumable_id}")
def update_consumable(consumable_id: str, value: ConsumablePayload):
    name = value.name.strip()
    if not name:
        raise HTTPException(422, "Enter a consumable name")
    reorder_url = _validate_url(value.reorder_url)
    now = time.time()
    with db(write=True) as connection:
        existing = connection.execute("SELECT id FROM consumables WHERE id=?", (consumable_id,)).fetchone()
        if not existing:
            raise HTTPException(404, "Consumable not found")
        connection.execute(
            """UPDATE consumables
               SET name=?, category=?, quantity=?, unit=?, min_qty=?, spec=?, vendor=?,
                   reorder_url=?, unit_cost=?, location=?, notes=?, updated=?
               WHERE id=?""",
            (
                name,
                value.category.strip() or "Props",
                value.quantity,
                value.unit.strip() or "pcs",
                value.min_qty,
                value.spec.strip(),
                value.vendor.strip(),
                reorder_url,
                value.unit_cost,
                value.location.strip(),
                value.notes.strip(),
                now,
                consumable_id,
            ),
        )
        _sync_consumable_drones(connection, consumable_id, value.drone_ids)
        row = connection.execute("SELECT * FROM consumables WHERE id=?", (consumable_id,)).fetchone()
        return _public_consumable(connection, row)


@router.post("/hangar/consumables/{consumable_id}/adjust")
def adjust_consumable(consumable_id: str, value: StockAdjust):
    if value.delta is None and value.quantity is None:
        raise HTTPException(422, "Provide a stock delta or target quantity")
    with db(write=True) as connection:
        row = connection.execute("SELECT * FROM consumables WHERE id=?", (consumable_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Consumable not found")
        next_qty = value.quantity if value.quantity is not None else max(0, row["quantity"] + value.delta)
        connection.execute(
            "UPDATE consumables SET quantity=?, updated=? WHERE id=?",
            (next_qty, time.time(), consumable_id),
        )
        updated = connection.execute("SELECT * FROM consumables WHERE id=?", (consumable_id,)).fetchone()
        return _public_consumable(connection, updated)


@router.delete("/hangar/consumables/{consumable_id}")
def delete_consumable(consumable_id: str):
    with db(write=True) as connection:
        existing = connection.execute("SELECT id FROM consumables WHERE id=?", (consumable_id,)).fetchone()
        if not existing:
            raise HTTPException(404, "Consumable not found")
        connection.execute("DELETE FROM consumables WHERE id=?", (consumable_id,))
    return {"deleted": consumable_id}


@router.get("/hangar/electronics")
def list_electronics():
    with db() as connection:
        rows = connection.execute(
            """SELECT e.*, d.name AS drone_name
               FROM electronics e
               LEFT JOIN drones d ON d.id=e.drone_id
               ORDER BY CASE e.state
                 WHEN 'faulty' THEN 1
                 WHEN 'issue' THEN 2
                 WHEN 'good' THEN 3
                 ELSE 4
               END, CASE e.kind
                 WHEN 'fc' THEN 1
                 WHEN 'vtx' THEN 2
                 WHEN 'camera' THEN 3
                 WHEN 'esc' THEN 4
                 WHEN 'receiver' THEN 5
                 WHEN 'gps' THEN 6
                 ELSE 7
               END, e.name ASC, e.created DESC"""
        ).fetchall()
        return [_public_electronic(connection, row) for row in rows]


@router.post("/hangar/electronics", status_code=201)
def create_electronic(value: ElectronicPayload):
    name = value.name.strip()
    if not name:
        raise HTTPException(422, "Enter a part name")
    purchase_url = _validate_url(value.purchase_url)
    now = time.time()
    eid = uid()
    with db(write=True) as connection:
        drone_id = _resolve_optional_drone_id(connection, value.drone_id)
        connection.execute(
            """INSERT INTO electronics(
                 id, name, kind, state, drone_id, serial, spec, vendor, purchase_url, cost, location, notes, created, updated
               ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                eid,
                name,
                value.kind,
                value.state,
                drone_id,
                value.serial.strip(),
                value.spec.strip(),
                value.vendor.strip(),
                purchase_url,
                value.cost,
                value.location.strip(),
                value.notes.strip(),
                now,
                now,
            ),
        )
        return _public_electronic(connection, _electronic_row(connection, eid))


@router.get("/hangar/electronics/{electronic_id}")
def get_electronic(electronic_id: str):
    with db() as connection:
        return _public_electronic(connection, _electronic_row(connection, electronic_id))


@router.put("/hangar/electronics/{electronic_id}")
def update_electronic(electronic_id: str, value: ElectronicPayload):
    name = value.name.strip()
    if not name:
        raise HTTPException(422, "Enter a part name")
    purchase_url = _validate_url(value.purchase_url)
    now = time.time()
    with db(write=True) as connection:
        _electronic_row(connection, electronic_id)
        drone_id = _resolve_optional_drone_id(connection, value.drone_id)
        connection.execute(
            """UPDATE electronics
               SET name=?, kind=?, state=?, drone_id=?, serial=?, spec=?, vendor=?,
                   purchase_url=?, cost=?, location=?, notes=?, updated=?
               WHERE id=?""",
            (
                name,
                value.kind,
                value.state,
                drone_id,
                value.serial.strip(),
                value.spec.strip(),
                value.vendor.strip(),
                purchase_url,
                value.cost,
                value.location.strip(),
                value.notes.strip(),
                now,
                electronic_id,
            ),
        )
        return _public_electronic(connection, _electronic_row(connection, electronic_id))


@router.patch("/hangar/electronics/{electronic_id}")
def patch_electronic(electronic_id: str, value: ElectronicPatch):
    now = time.time()
    with db(write=True) as connection:
        row = _electronic_row(connection, electronic_id)
        state = value.state if value.state is not None else row["state"]
        drone_id = (
            _resolve_optional_drone_id(connection, value.drone_id)
            if "drone_id" in value.model_fields_set
            else row["drone_id"]
        )
        location = value.location.strip() if value.location is not None else row["location"]
        notes = value.notes.strip() if value.notes is not None else row["notes"]
        connection.execute(
            "UPDATE electronics SET state=?, drone_id=?, location=?, notes=?, updated=? WHERE id=?",
            (state, drone_id, location, notes, now, electronic_id),
        )
        return _public_electronic(connection, _electronic_row(connection, electronic_id))


@router.delete("/hangar/electronics/{electronic_id}")
def delete_electronic(electronic_id: str):
    with db(write=True) as connection:
        _electronic_row(connection, electronic_id)
        connection.execute("DELETE FROM electronics WHERE id=?", (electronic_id,))
    return {"deleted": electronic_id}


@router.put("/hangar/drones/{drone_id}/electronics")
def sync_drone_electronics(drone_id: str, value: DroneElectronicsSync):
    now = time.time()
    with db(write=True) as connection:
        _drone_row(connection, drone_id)
        wanted = list(dict.fromkeys(value.electronic_ids))
        valid = {r["id"] for r in connection.execute("SELECT id FROM electronics")}
        wanted_valid = [eid for eid in wanted if eid in valid]
        current_ids = [
            r["id"] for r in connection.execute("SELECT id FROM electronics WHERE drone_id=?", (drone_id,))
        ]
        for eid in current_ids:
            if eid not in wanted_valid:
                connection.execute("UPDATE electronics SET drone_id=NULL, updated=? WHERE id=?", (now, eid))
        for eid in wanted_valid:
            connection.execute("UPDATE electronics SET drone_id=?, updated=? WHERE id=?", (drone_id, now, eid))
        connection.execute("UPDATE drones SET updated=? WHERE id=?", (now, drone_id))
        return _public_drone(connection, _drone_row(connection, drone_id), include_backups=True)


@router.post("/hangar/electronics/{electronic_id}/issues", status_code=201)
def create_electronic_issue(electronic_id: str, value: ElectronicIssueCreate):
    summary = value.summary.strip()
    if not summary:
        raise HTTPException(422, "Describe the problem")
    now = time.time()
    issue_id = uid()
    with db(write=True) as connection:
        row = _electronic_row(connection, electronic_id)
        connection.execute(
            """INSERT INTO electronic_issues(id, electronic_id, summary, resolved, created, resolved_at)
               VALUES(?,?,?,0,?,NULL)""",
            (issue_id, electronic_id, summary, now),
        )
        next_state = value.state if value.state is not None else ("issue" if row["state"] == "good" else row["state"])
        connection.execute(
            "UPDATE electronics SET state=?, updated=? WHERE id=?",
            (next_state, now, electronic_id),
        )
        return _public_electronic(connection, _electronic_row(connection, electronic_id))


@router.patch("/hangar/electronics/{electronic_id}/issues/{issue_id}")
def patch_electronic_issue(electronic_id: str, issue_id: str, value: ElectronicIssuePatch):
    now = time.time()
    with db(write=True) as connection:
        _electronic_row(connection, electronic_id)
        issue = connection.execute(
            "SELECT * FROM electronic_issues WHERE id=? AND electronic_id=?",
            (issue_id, electronic_id),
        ).fetchone()
        if not issue:
            raise HTTPException(404, "Issue not found")
        summary = value.summary.strip() if value.summary is not None else issue["summary"]
        if not summary:
            raise HTTPException(422, "Problem summary cannot be empty")
        resolved = int(value.resolved) if value.resolved is not None else issue["resolved"]
        resolved_at = (
            now
            if value.resolved is True and not issue["resolved"]
            else (None if value.resolved is False else issue["resolved_at"])
        )
        connection.execute(
            "UPDATE electronic_issues SET summary=?, resolved=?, resolved_at=? WHERE id=?",
            (summary, resolved, resolved_at, issue_id),
        )
        if value.state is not None:
            connection.execute(
                "UPDATE electronics SET state=?, updated=? WHERE id=?",
                (value.state, now, electronic_id),
            )
        else:
            connection.execute("UPDATE electronics SET updated=? WHERE id=?", (now, electronic_id))
        return _public_electronic(connection, _electronic_row(connection, electronic_id))


@router.delete("/hangar/electronics/{electronic_id}/issues/{issue_id}")
def delete_electronic_issue(electronic_id: str, issue_id: str):
    now = time.time()
    with db(write=True) as connection:
        _electronic_row(connection, electronic_id)
        issue = connection.execute(
            "SELECT id FROM electronic_issues WHERE id=? AND electronic_id=?",
            (issue_id, electronic_id),
        ).fetchone()
        if not issue:
            raise HTTPException(404, "Issue not found")
        connection.execute("DELETE FROM electronic_issues WHERE id=?", (issue_id,))
        connection.execute("UPDATE electronics SET updated=? WHERE id=?", (now, electronic_id))
        return _public_electronic(connection, _electronic_row(connection, electronic_id))


def _safe_blackbox_name(raw_name: str, drone_name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", raw_name.replace("\\", "/").split("/")[-1]).strip("._")
    if not cleaned:
        slug = re.sub(r"[^A-Za-z0-9_-]+", "_", drone_name).strip("_") or "drone"
        cleaned = f"{slug}_{datetime.now().strftime('%Y%m%d_%H%M%S')}.bbl"
    ext = Path(cleaned).suffix.lower()
    if ext not in (".bbl", ".bfl", ".txt", ".log"):
        stem, ext = cleaned, ".bbl"
    else:
        stem = cleaned[:-len(ext)]
    return f"{stem[:180 - len(ext)]}{ext}"


@router.post("/hangar/drones/{drone_id}/blackbox", status_code=201)
async def upload_blackbox(
    drone_id: str,
    request: Request,
    filename: str = "",
    source: BlackboxSource = "upload",
    notes: str = "",
    x_expected_size: int | None = Header(default=None),
    x_expected_sha256: str | None = Header(default=None),
):
    with db() as connection:
        drone = _drone_row(connection, drone_id)
        drone_name = drone["name"]

    log_id = uid()
    safe_name = _safe_blackbox_name(filename, drone_name)
    ext = Path(safe_name).suffix.lower()
    rel = f"hangar/blackbox/{log_id}{ext}"
    dest = (DATA / rel).resolve()
    bb_root = (DATA / "hangar" / "blackbox").resolve()
    if not dest.is_relative_to(bb_root):
        raise HTTPException(400, "Invalid storage path")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(f"{ext}.part")

    hasher = hashlib.sha256()
    total = 0
    try:
        with tmp.open("wb") as out:
            async for chunk in request.stream():
                if not chunk:
                    continue
                total += len(chunk)
                if total > MAX_BLACKBOX_BYTES:
                    raise HTTPException(413, "Blackbox log exceeds 256 MB limit")
                hasher.update(chunk)
                out.write(chunk)
            out.flush()
            os.fsync(out.fileno())
        if total == 0:
            raise HTTPException(422, "Blackbox log is empty")
        digest = hasher.hexdigest()
        if x_expected_size is not None and total != x_expected_size:
            raise HTTPException(422, f"Upload size mismatch ({total} received vs {x_expected_size} expected)")
        if x_expected_sha256 and digest.lower() != x_expected_sha256.strip().lower():
            raise HTTPException(422, "Upload checksum mismatch — file verification failed")
        os.replace(tmp, dest)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise

    try:
        parsed = await run_in_threadpool(parse_blackbox_headers, dest)
        now = time.time()
        with db(write=True) as connection:
            _drone_row(connection, drone_id)
            connection.execute(
                """INSERT INTO blackbox_logs(
                     id, drone_id, filename, stored_path, size, sha256, source,
                     firmware, craft_name, sessions, logged_at, notes, meta, created
                   ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    log_id,
                    drone_id,
                    safe_name,
                    rel,
                    total,
                    digest,
                    source,
                    parsed["firmware"],
                    parsed["craft_name"],
                    parsed["sessions"],
                    parsed["logged_at"],
                    notes.strip()[:2000],
                    pack(parsed["meta"]),
                    now,
                ),
            )
            connection.execute("UPDATE drones SET updated=? WHERE id=?", (now, drone_id))
            row = connection.execute("SELECT * FROM blackbox_logs WHERE id=?", (log_id,)).fetchone()
            return _public_blackbox(row)
    except BaseException:
        dest.unlink(missing_ok=True)
        raise


@router.get("/hangar/blackbox/{log_id}/download")
def download_blackbox(log_id: str):
    with db() as connection:
        row = connection.execute("SELECT * FROM blackbox_logs WHERE id=?", (log_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Blackbox log not found")
        path = (DATA / row["stored_path"]).resolve()
        filename = row["filename"]
    bb_root = (DATA / "hangar" / "blackbox").resolve()
    if not path.is_relative_to(bb_root) or not path.is_file():
        raise HTTPException(404, "Blackbox log file missing on disk")
    return FileResponse(path, media_type="application/octet-stream", filename=filename)


@router.patch("/hangar/blackbox/{log_id}")
def patch_blackbox(log_id: str, value: BlackboxPatch):
    with db(write=True) as connection:
        row = connection.execute("SELECT * FROM blackbox_logs WHERE id=?", (log_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Blackbox log not found")
        drone = _drone_row(connection, row["drone_id"])
        filename = _safe_blackbox_name(value.filename, drone["name"]) if value.filename is not None else row["filename"]
        notes = value.notes.strip() if value.notes is not None else row["notes"]
        connection.execute("UPDATE blackbox_logs SET filename=?, notes=? WHERE id=?", (filename, notes, log_id))
        updated = connection.execute("SELECT * FROM blackbox_logs WHERE id=?", (log_id,)).fetchone()
        return _public_blackbox(updated)


@router.delete("/hangar/blackbox/{log_id}")
def delete_blackbox(log_id: str):
    stored_path = None
    with db(write=True) as connection:
        row = connection.execute("SELECT * FROM blackbox_logs WHERE id=?", (log_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Blackbox log not found")
        stored_path = row["stored_path"]
        connection.execute("DELETE FROM blackbox_logs WHERE id=?", (log_id,))
        connection.execute("UPDATE drones SET updated=? WHERE id=?", (time.time(), row["drone_id"]))
    if stored_path:
        path = (DATA / stored_path).resolve()
        bb_root = (DATA / "hangar" / "blackbox").resolve()
        if path.is_relative_to(bb_root):
            path.unlink(missing_ok=True)
    return {"deleted": log_id}
