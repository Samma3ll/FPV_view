import ipaddress
import os
import re
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import Field

from . import edit
from .db import NAS_ROOT, db, uid

router = APIRouter(prefix="/api/nas", tags=["nas"])

Protocol = Literal["smb", "nfs"]
SmbVersion = Literal["", "3.1.1", "3.0", "2.1", "2.0"]
NfsVersion = Literal["", "4.2", "4.1", "4.0", "3"]

HOST_PATTERN = re.compile(
    r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$"
)
SHARE_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
MOUNT_OPT_TOKEN = re.compile(r"^[A-Za-z0-9_]+(?:=[A-Za-z0-9._-]+)?$")
FORBIDDEN_MOUNT_KEYS = {
    "addr",
    "clientaddr",
    "cred",
    "credentials",
    "dev",
    "domain",
    "dom",
    "exec",
    "guest",
    "pass",
    "password",
    "ro",
    "rw",
    "suid",
    "user",
    "username",
    "vers",
    "workgroup",
}
NETWORK_FS_TYPES = {"cifs", "smb3", "nfs", "nfs4"}
MOUNT_TIMEOUT_SECONDS = 20
UMOUNT_TIMEOUT_SECONDS = 10

_LOCKS_GUARD = threading.Lock()
_SHARE_LOCKS: dict[str, threading.Lock] = {}
_MOUNTED_VERSION: dict[str, float] = {}


class NasError(FileNotFoundError):
    pass


class NasNotFound(NasError):
    pass


class NasUnavailable(NasError):
    pass


def _lock_for(share_id: str) -> threading.Lock:
    with _LOCKS_GUARD:
        lock = _SHARE_LOCKS.get(share_id)
        if lock is None:
            lock = threading.Lock()
            _SHARE_LOCKS[share_id] = lock
        return lock


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in value)


def validate_host(host: str) -> str:
    cleaned = host.strip()
    if not cleaned or len(cleaned) > 253:
        raise ValueError("Enter a valid NAS hostname or IP address")
    if cleaned.startswith("[") and cleaned.endswith("]"):
        cleaned = cleaned[1:-1]
    if _has_control_chars(cleaned) or any(ch in cleaned for ch in (" ", "\t", "/", "\\", ";", "&", "|", "$", "`", "'", '"')):
        raise ValueError("NAS host contains invalid characters")
    if ".." in cleaned or cleaned.startswith("-"):
        raise ValueError("Enter a valid NAS hostname or IP address")
    try:
        ipaddress.ip_address(cleaned)
        return cleaned
    except ValueError:
        pass
    if not HOST_PATTERN.fullmatch(cleaned):
        raise ValueError("Enter a valid NAS hostname or IP address")
    return cleaned


def validate_share_path(protocol: Protocol, share_path: str) -> str:
    cleaned = share_path.strip().replace("\\", "/")
    if not cleaned or len(cleaned) > 500 or _has_control_chars(cleaned):
        raise ValueError("Enter a valid share name or export path")
    if protocol == "smb":
        cleaned = cleaned.strip("/")
        if not cleaned or cleaned.startswith("-"):
            raise ValueError("Enter an SMB share name (for example: drone or media/fpv)")
        parts = [part for part in cleaned.split("/") if part]
        if not parts or any(part in (".", "..") for part in parts):
            raise ValueError("SMB share path cannot contain '.' or '..' segments")
        return "/".join(parts)
    # NFS export path
    if ":" in cleaned or cleaned.startswith("-"):
        raise ValueError("Enter an NFS export path (for example: /volume1/drone)")
    if not cleaned.startswith("/"):
        cleaned = "/" + cleaned
    while "//" in cleaned:
        cleaned = cleaned.replace("//", "/")
    if cleaned != "/":
        cleaned = cleaned.rstrip("/")
    parts = [part for part in cleaned.split("/") if part]
    if any(part in (".", "..") for part in parts):
        raise ValueError("NFS export path cannot contain '.' or '..' segments")
    return cleaned


def validate_cred_field(value: str, label: str) -> str:
    if "\r" in value or "\n" in value or "\x00" in value:
        raise ValueError(f"{label} cannot contain line breaks or null characters")
    return value


def validate_mount_opts(opts: str) -> str:
    cleaned = opts.strip()
    if not cleaned:
        return ""
    tokens: list[str] = []
    for raw in cleaned.split(","):
        token = raw.strip()
        if not token:
            continue
        if not MOUNT_OPT_TOKEN.fullmatch(token):
            raise ValueError(f"Unsupported mount option: {token}")
        key = token.split("=", 1)[0].lower()
        if key in FORBIDDEN_MOUNT_KEYS:
            raise ValueError(f"Mount option '{key}' is managed automatically by FPV View")
        tokens.append(token)
    return ",".join(tokens)


def mount_point_for(share_id: str) -> Path:
    if not SHARE_ID_PATTERN.fullmatch(share_id):
        raise NasNotFound("Invalid NAS share identifier")
    root = NAS_ROOT.resolve()
    target = (root / share_id).resolve()
    if not target.is_relative_to(root) or target == root:
        raise NasNotFound("Invalid NAS share identifier")
    return target


def is_mounted(mount_point: Path) -> bool:
    proc_mounts = Path("/proc/mounts")
    target = str(mount_point)
    if proc_mounts.is_file():
        try:
            for line in proc_mounts.read_text(encoding="utf-8", errors="replace").splitlines():
                parts = line.split()
                if len(parts) >= 3:
                    point = parts[1].replace("\\040", " ")
                    fstype = parts[2].lower()
                    if point == target and fstype in NETWORK_FS_TYPES:
                        return True
            return False
        except OSError:
            pass
    try:
        return mount_point.is_mount()
    except OSError:
        return False


def _friendly_mount_error(protocol: str, detail: str, secret: str = "") -> str:
    text = (detail or "").strip()
    if secret:
        text = text.replace(secret, "***")
    lower = text.lower()
    if protocol == "smb" and "unable to apply new capability set" in lower:
        hint = "SMB mount helper lacks required capabilities — enable SYS_ADMIN and DAC_READ_SEARCH for app and worker in compose.yaml."
    elif "timed out" in lower or "timeout" in lower:
        hint = "Connection timed out — check the NAS host/IP and network reachability."
    elif "error(13)" in lower or "permission denied" in lower or "access denied" in lower or "logon_failure" in lower:
        if protocol == "smb":
            hint = "Authentication failed or access denied — check username, password, domain, and share permissions."
        else:
            hint = "Access denied by NFS server — check the export path (including case), allowed client IP/subnet, and privileged-port requirements."
    elif "error(2)" in lower or "no such file" in lower or "bad_network_name" in lower or "does not exist" in lower:
        hint = "Share or export path not found on the NAS."
    elif "error(111)" in lower or "connection refused" in lower:
        hint = f"Connection refused — verify the NAS host/IP and that {protocol.upper()} is enabled."
    elif "error(112)" in lower or "host is down" in lower or "no route to host" in lower or "name or service not known" in lower or "could not resolve" in lower:
        hint = "NAS host is unreachable or could not be resolved."
    elif "error(95)" in lower or "operation not supported" in lower or "protocol not supported" in lower:
        hint = f"Negotiated {protocol.upper()} version was rejected — try selecting a specific protocol version."
    elif "operation not permitted" in lower:
        if protocol == "nfs":
            hint = "NFS mount not permitted — check container SYS_ADMIN capability and the server's export/privileged-port policy."
        else:
            hint = "Container lacks mount permission (ensure SYS_ADMIN capability is enabled in compose.yaml)."
    elif "not found" in lower and ("mount.cifs" in lower or "mount.nfs" in lower or "no such file" in lower):
        hint = f"Required {protocol.upper()} mount helper is not installed in the container."
    else:
        hint = f"Failed to mount {protocol.upper()} share."
    first_line = next((line.strip() for line in text.splitlines() if line.strip()), "")
    if first_line and first_line.lower() not in hint.lower():
        return f"{hint} ({first_line[:220]})"
    return hint


def _unmount_unlocked(mount_point: Path, share_id: str) -> None:
    if is_mounted(mount_point):
        try:
            result = subprocess.run(
                ["umount", str(mount_point)],
                capture_output=True,
                text=True,
                timeout=UMOUNT_TIMEOUT_SECONDS,
                shell=False,
            )
            if result.returncode != 0:
                subprocess.run(
                    ["umount", "-l", str(mount_point)],
                    capture_output=True,
                    text=True,
                    timeout=UMOUNT_TIMEOUT_SECONDS,
                    shell=False,
                )
        except (OSError, subprocess.TimeoutExpired):
            try:
                subprocess.run(
                    ["umount", "-l", str(mount_point)],
                    capture_output=True,
                    text=True,
                    timeout=UMOUNT_TIMEOUT_SECONDS,
                    shell=False,
                )
            except (OSError, subprocess.TimeoutExpired):
                pass
    _MOUNTED_VERSION.pop(share_id, None)
    if not is_mounted(mount_point):
        try:
            mount_point.rmdir()
        except OSError:
            pass


def _mount_unlocked(row) -> Path:
    share_id = row["id"]
    protocol = row["protocol"]
    host = validate_host(row["host"])
    share_path = validate_share_path(protocol, row["share_path"])
    extra_opts = validate_mount_opts(row["mount_opts"] or "")
    read_only = bool(row["read_only"]) if "read_only" in row.keys() else True
    mount_point = mount_point_for(share_id)
    try:
        NAS_ROOT.mkdir(parents=True, exist_ok=True)
        mount_point.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise NasUnavailable(f"Cannot create NAS mount directory: {exc.strerror or exc}") from exc

    opts = ["ro" if read_only else "rw", "nosuid", "nodev", "noexec"]
    cred_path: str | None = None
    try:
        if protocol == "smb":
            opts.extend(["iocharset=utf8", "noserverino", "soft"])
            if row["smb_version"]:
                opts.append(f"vers={row['smb_version']}")
            username = row["username"] or ""
            password = row["password"] or ""
            domain = row["domain"] or ""
            if username:
                fd, cred_path = tempfile.mkstemp(prefix="fpv-smb-", suffix=".cred")
                try:
                    if hasattr(os, "fchmod"):
                        os.fchmod(fd, 0o600)
                    with os.fdopen(fd, "w", encoding="utf-8") as handle:
                        handle.write(f"username={username}\n")
                        handle.write(f"password={password}\n")
                        if domain:
                            handle.write(f"domain={domain}\n")
                except Exception:
                    try:
                        os.close(fd)
                    except OSError:
                        pass
                    raise
                opts.append(f"credentials={cred_path}")
            else:
                opts.append("guest")
            if extra_opts:
                opts.extend(extra_opts.split(","))
            remote = f"//{host}/{share_path}"
            cmd = ["mount", "-t", "cifs", remote, str(mount_point), "-o", ",".join(opts)]
        elif protocol == "nfs":
            opts.extend(["nolock", "soft", "timeo=50", "retrans=2"])
            nfs_version = row["nfs_version"] if "nfs_version" in row.keys() else ""
            if nfs_version:
                opts.append(f"vers={nfs_version}")
            if extra_opts:
                opts.extend(extra_opts.split(","))
            remote = f"[{host}]:{share_path}" if ":" in host else f"{host}:{share_path}"
            cmd = ["mount", "-t", "nfs", remote, str(mount_point), "-o", ",".join(opts)]
        else:
            raise NasUnavailable(f"Unsupported NAS protocol: {protocol}")

        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=MOUNT_TIMEOUT_SECONDS,
            shell=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise NasUnavailable(_friendly_mount_error(protocol, "Connection timed out")) from exc
    except FileNotFoundError as exc:
        raise NasUnavailable(
            f"Mount utility is unavailable in this environment ({exc.filename or 'mount'}). Run FPV View via Docker Compose."
        ) from exc
    finally:
        if cred_path:
            try:
                os.unlink(cred_path)
            except OSError:
                pass

    # NasUnavailable inherits FileNotFoundError; keep mount failures outside the
    # handler for a missing executable so the server's actual error survives.
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()
        raise NasUnavailable(_friendly_mount_error(protocol, detail, row["password"] or ""))

    _MOUNTED_VERSION[share_id] = float(row["updated"])
    return mount_point


def _set_last_error(share_id: str, message: str) -> None:
    try:
        with db(write=True) as connection:
            connection.execute("UPDATE nas_shares SET last_error=? WHERE id=?", (message[:500], share_id))
    except Exception:
        pass


def ensure_mounted(share_id: str, *, force_remount: bool = False) -> Path:
    mount_point = mount_point_for(share_id)
    with _lock_for(share_id):
        with db() as connection:
            row = connection.execute("SELECT * FROM nas_shares WHERE id=?", (share_id,)).fetchone()
        if not row:
            if is_mounted(mount_point):
                _unmount_unlocked(mount_point, share_id)
            raise NasNotFound("NAS share not found")
        mounted = is_mounted(mount_point)
        if not row["enabled"]:
            if mounted:
                _unmount_unlocked(mount_point, share_id)
            raise NasUnavailable(f'NAS share "{row["name"]}" is disconnected. Connect it in Manage NAS.')
        version = float(row["updated"])
        if mounted and not force_remount:
            known = _MOUNTED_VERSION.get(share_id)
            if known is None or known == version:
                _MOUNTED_VERSION[share_id] = version
                return mount_point
        if mounted:
            _unmount_unlocked(mount_point, share_id)
        try:
            point = _mount_unlocked(row)
        except NasUnavailable as exc:
            _set_last_error(share_id, str(exc))
            raise
        if row["last_error"]:
            _set_last_error(share_id, "")
        return point


def disconnect_share(share_id: str) -> None:
    mount_point = mount_point_for(share_id)
    with _lock_for(share_id):
        _unmount_unlocked(mount_point, share_id)


def mount_enabled_shares() -> None:
    try:
        with db() as connection:
            rows = list(connection.execute("SELECT id, name FROM nas_shares WHERE enabled=1 ORDER BY created"))
    except Exception as exc:
        print(f"NAS startup check skipped: {exc}", flush=True)
        return
    for row in rows:
        try:
            ensure_mounted(row["id"])
            print(f'NAS mounted: {row["name"]} ({row["id"]})', flush=True)
        except Exception as exc:
            print(f'NAS auto-mount failed for {row["name"]}: {exc}', flush=True)


def start_auto_mount() -> None:
    threading.Thread(target=mount_enabled_shares, name="nas-automount", daemon=True).start()


def _public_share(connection, row) -> dict:
    mount_point = mount_point_for(row["id"])
    media_count = connection.execute(
        "SELECT COUNT(*) FROM media WHERE nas_share=?",
        (row["id"],),
    ).fetchone()[0]
    return {
        "id": row["id"],
        "name": row["name"],
        "protocol": row["protocol"],
        "host": row["host"],
        "share_path": row["share_path"],
        "username": row["username"],
        "has_password": bool(row["password"]),
        "domain": row["domain"],
        "smb_version": row["smb_version"],
        "nfs_version": row["nfs_version"] if "nfs_version" in row.keys() else "",
        "read_only": bool(row["read_only"]) if "read_only" in row.keys() else True,
        "mount_opts": row["mount_opts"],
        "enabled": bool(row["enabled"]),
        "mounted": is_mounted(mount_point),
        "mount_path": str(mount_point),
        "last_error": row["last_error"],
        "media_count": media_count,
        "created": row["created"],
        "updated": row["updated"],
    }


def _get_share_row(connection, share_id: str):
    row = connection.execute("SELECT * FROM nas_shares WHERE id=?", (share_id,)).fetchone()
    if not row:
        raise HTTPException(404, "NAS share not found")
    return row


class NasShareCreate(edit.Model):
    name: str = Field(min_length=1, max_length=100)
    protocol: Protocol
    host: str = Field(min_length=1, max_length=253)
    share_path: str = Field(min_length=1, max_length=500)
    username: str = Field(default="", max_length=128)
    password: str = Field(default="", max_length=256)
    domain: str = Field(default="", max_length=128)
    smb_version: SmbVersion = ""
    nfs_version: NfsVersion = ""
    read_only: bool = True
    mount_opts: str = Field(default="", max_length=256)
    auto_mount: bool = True


class NasShareUpdate(edit.Model):
    name: str = Field(min_length=1, max_length=100)
    protocol: Protocol
    host: str = Field(min_length=1, max_length=253)
    share_path: str = Field(min_length=1, max_length=500)
    username: str = Field(default="", max_length=128)
    password: str | None = Field(default=None, max_length=256)
    clear_password: bool = False
    domain: str = Field(default="", max_length=128)
    smb_version: SmbVersion = ""
    nfs_version: NfsVersion = ""
    read_only: bool = True
    mount_opts: str = Field(default="", max_length=256)
    enabled: bool | None = None
    auto_mount: bool = True


def _validated_fields(value: NasShareCreate | NasShareUpdate, *, existing_password: str = "") -> dict:
    name = value.name.strip()
    if not name or _has_control_chars(name):
        raise HTTPException(422, "Enter a display name for this NAS share")
    try:
        host = validate_host(value.host)
        share_path = validate_share_path(value.protocol, value.share_path)
        username = validate_cred_field(value.username.strip(), "Username") if value.protocol == "smb" else ""
        domain = validate_cred_field(value.domain.strip(), "Domain") if value.protocol == "smb" else ""
        mount_opts = validate_mount_opts(value.mount_opts)
        if value.protocol == "smb":
            if isinstance(value, NasShareUpdate):
                if value.clear_password:
                    password = ""
                elif value.password is None:
                    password = existing_password
                else:
                    password = validate_cred_field(value.password, "Password")
            else:
                password = validate_cred_field(value.password, "Password")
        else:
            password = ""
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {
        "name": name,
        "protocol": value.protocol,
        "host": host,
        "share_path": share_path,
        "username": username,
        "password": password,
        "domain": domain,
        "smb_version": value.smb_version if value.protocol == "smb" else "",
        "nfs_version": value.nfs_version if value.protocol == "nfs" else "",
        "read_only": 1 if value.read_only else 0,
        "mount_opts": mount_opts,
    }


@router.get("/shares")
def list_shares():
    with db() as connection:
        rows = list(connection.execute("SELECT * FROM nas_shares ORDER BY name COLLATE NOCASE, created"))
        return [_public_share(connection, row) for row in rows]


@router.post("/shares", status_code=201)
def create_share(value: NasShareCreate):
    fields = _validated_fields(value)
    share_id = uid()
    now = time.time()
    enabled = 1 if value.auto_mount else 0
    with db(write=True) as connection:
        connection.execute(
            """INSERT INTO nas_shares(
                id, name, protocol, host, share_path, username, password, domain,
                smb_version, nfs_version, read_only, mount_opts, enabled, last_error, created, updated
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                share_id,
                fields["name"],
                fields["protocol"],
                fields["host"],
                fields["share_path"],
                fields["username"],
                fields["password"],
                fields["domain"],
                fields["smb_version"],
                fields["nfs_version"],
                fields["read_only"],
                fields["mount_opts"],
                enabled,
                "",
                now,
                now,
            ),
        )
    if value.auto_mount:
        try:
            ensure_mounted(share_id, force_remount=True)
        except NasError:
            pass
    with db() as connection:
        return _public_share(connection, _get_share_row(connection, share_id))


@router.put("/shares/{share_id}")
def update_share(share_id: str, value: NasShareUpdate):
    with db(write=True) as connection:
        existing = _get_share_row(connection, share_id)
        fields = _validated_fields(value, existing_password=existing["password"])
        enabled = existing["enabled"] if value.enabled is None else (1 if value.enabled else 0)
        now = time.time()
        connection.execute(
            """UPDATE nas_shares
               SET name=?, protocol=?, host=?, share_path=?, username=?, password=?, domain=?,
                   smb_version=?, nfs_version=?, read_only=?, mount_opts=?, enabled=?, last_error='', updated=?
               WHERE id=?""",
            (
                fields["name"],
                fields["protocol"],
                fields["host"],
                fields["share_path"],
                fields["username"],
                fields["password"],
                fields["domain"],
                fields["smb_version"],
                fields["nfs_version"],
                fields["read_only"],
                fields["mount_opts"],
                enabled,
                now,
                share_id,
            ),
        )
    if enabled and value.auto_mount:
        try:
            ensure_mounted(share_id, force_remount=True)
        except NasError:
            pass
    elif not enabled:
        disconnect_share(share_id)
    with db() as connection:
        return _public_share(connection, _get_share_row(connection, share_id))


@router.post("/shares/{share_id}/connect")
def connect_share(share_id: str):
    with db(write=True) as connection:
        _get_share_row(connection, share_id)
        connection.execute("UPDATE nas_shares SET enabled=1, last_error='', updated=? WHERE id=?", (time.time(), share_id))
    try:
        ensure_mounted(share_id, force_remount=True)
    except NasError:
        pass
    with db() as connection:
        return _public_share(connection, _get_share_row(connection, share_id))


@router.post("/shares/{share_id}/disconnect")
def disconnect_share_endpoint(share_id: str):
    with db(write=True) as connection:
        _get_share_row(connection, share_id)
        connection.execute("UPDATE nas_shares SET enabled=0, last_error='', updated=? WHERE id=?", (time.time(), share_id))
    disconnect_share(share_id)
    with db() as connection:
        return _public_share(connection, _get_share_row(connection, share_id))


@router.delete("/shares/{share_id}")
def delete_share(share_id: str):
    with db() as connection:
        _get_share_row(connection, share_id)
        media_count = connection.execute("SELECT COUNT(*) FROM media WHERE nas_share=?", (share_id,)).fetchone()[0]
    disconnect_share(share_id)
    with db(write=True) as connection:
        connection.execute("DELETE FROM nas_shares WHERE id=?", (share_id,))
    return {"ok": True, "id": share_id, "media_count": media_count}
