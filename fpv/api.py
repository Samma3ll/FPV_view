import asyncio
import json
import os
import re
import shutil
import time
from contextlib import asynccontextmanager
from ipaddress import IPv4Address
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import edit, hangar, nas, review
from .db import AUDIO, DATA, IMPORTS, SIDECARS, VIDEO, db, decoded, enqueue, enqueue_media, initialize, pack, uid

CHUNK = 8 * 1024 * 1024
WEB = Path(os.environ.get("FPV_WEB", "/app/web"))


@asynccontextmanager
async def lifespan(_):
    initialize()
    nas.start_auto_mount()
    yield


app = FastAPI(title="FPV View", lifespan=lifespan)
app.include_router(hangar.router)
app.include_router(nas.router)
allowed_hosts = ["localhost", "127.0.0.1", "app"]
if lan_ip := os.environ.get("FPV_LAN_IP"):
    allowed_hosts.append(str(IPv4Address(lan_ip)))
app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts)


@app.middleware("http")
async def same_origin(request, call_next):
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        origin = request.headers.get("origin")
        if origin and origin != f'{request.url.scheme}://{request.headers.get("host")}':
            return _json_error(403, "Use the editor's local origin")
        if request.headers.get("sec-fetch-site") == "cross-site":
            return _json_error(403, "Use the editor's local origin")
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    return response


def _json_error(code, message):
    from fastapi.responses import JSONResponse
    return JSONResponse({"detail": message}, status_code=code)


def one(connection, table, identifier):
    row = connection.execute(f"SELECT * FROM {table} WHERE id=?", (identifier,)).fetchone()
    if not row:
        raise HTTPException(404, "Record not found")
    return row


def public_settings(settings):
    return {"workflow": "auto", "flight_bookends": False, "drone_id": None, **json.loads(settings)}


def settings_for(connection, project):
    return public_settings(one(connection, "projects", project)["settings"])


def public_media(row):
    item = decoded(row, "meta")
    item.pop("path")
    item.pop("fingerprint")
    proxy = item["proxy"]
    item["proxy"] = f'/api/media/{item["id"]}/proxy?v={Path(proxy).stem}' if proxy else None
    item["thumb"] = f'/api/media/{item["id"]}/thumb' if item["thumb"] else None
    return item


def snapshot(project):
    with db() as connection:
        settings = settings_for(connection, project)
        media_rows = list(connection.execute("SELECT * FROM media WHERE project=? ORDER BY created", (project,)))
        media = [public_media(row) for row in media_rows]
        sidecars = [row for row in media_rows if row["kind"] == "sidecar"]
        for item, row in zip(media, media_rows):
            item["sidecars"] = [
                sidecar["name"] for sidecar in sidecars
                if row["kind"] == "video" and row["referenced"] == sidecar["referenced"]
                and row["nas_share"] == sidecar["nas_share"]
                and (not row["referenced"] or Path(row["path"]).parent == Path(sidecar["path"]).parent)
                and Path(item["name"]).stem.casefold() == Path(sidecar["name"]).stem.casefold()
            ]
        uploads = [dict(row) for row in connection.execute(
            "SELECT id, name, size, offset, kind FROM uploads WHERE project=? AND state='open' ORDER BY created", (project,)
        )]
        jobs = [decoded(row, "result") for row in connection.execute(
            """SELECT id, kind, media, state, progress, message, error, result, created
            FROM jobs WHERE project=? ORDER BY created DESC LIMIT 100""", (project,)
        )]
        marks = [dict(row) for row in connection.execute(
            "SELECT k.* FROM marks k JOIN media m ON m.id=k.media WHERE m.project=? ORDER BY k.start_us", (project,)
        )]
        analyses = {row["media"]: json.loads(row["result"]) for row in connection.execute(
            """SELECT a.* FROM media_analysis a JOIN media m ON m.id=a.media WHERE m.project=?""", (project,)
        )}
        flight_events = {row["media"]: json.loads(row["result"]) for row in connection.execute(
            """SELECT f.* FROM media_flight_events f JOIN media m ON m.id=f.media WHERE m.project=?""", (project,)
        )}
        timeline = {format: edit.current(connection, project, format) for format in edit.FORMATS}
        corrections = review.corrections(connection, project)
        for records, field in ((analyses, "moments"), (flight_events, "events")):
            for key, record in records.items():
                record[field] = [review.apply(moment, corrections.get(key, {})) for moment in record[field]]
                for moment in record[field]:
                    if moment.get("thumb"):
                        moment["thumb"] = f'/api/media/{key}/moments/{moment["id"]}'
    return {"id": project, "settings": settings, "media": media, "jobs": jobs, "uploads": uploads,
            "marks": marks, "analyses": analyses, "flight_events": flight_events, "edits": timeline}


@app.get("/api/health")
def health():
    with db() as connection:
        connection.execute("SELECT 1")
    return {"status": "ok"}


def project_summary(connection, row):
    project_id = row["id"]
    settings = public_settings(row["settings"])
    media_stats = connection.execute(
        """SELECT
             COALESCE(SUM(CASE WHEN kind='video' THEN 1 ELSE 0 END), 0) AS video_count,
             COALESCE(SUM(CASE WHEN kind='audio' THEN 1 ELSE 0 END), 0) AS audio_count,
             COALESCE(SUM(size), 0) AS media_size,
             MAX(created) AS last_media
           FROM media WHERE project=?""",
        (project_id,),
    ).fetchone()
    thumb_row = connection.execute(
        "SELECT id FROM media WHERE project=? AND kind='video' AND thumb IS NOT NULL ORDER BY created ASC LIMIT 1",
        (project_id,),
    ).fetchone()
    job_stats = connection.execute(
        """SELECT
             COALESCE(SUM(CASE WHEN state IN ('queued','running','cancelling') THEN 1 ELSE 0 END), 0) AS active_jobs,
             COALESCE(SUM(CASE WHEN kind='render' AND state='done' THEN 1 ELSE 0 END), 0) AS output_count,
             MAX(updated) AS last_job
           FROM jobs WHERE project=?""",
        (project_id,),
    ).fetchone()
    edits_summary = {}
    clip_count = 0
    last_edit = 0.0
    for fmt in edit.FORMATS:
        current = edit.current(connection, project_id, fmt)
        clips = current["clips"]
        edits_summary[fmt] = {
            "version": current["version"],
            "clip_count": len(clips),
            "duration_us": sum(edit.duration(item) for item in clips),
        }
        clip_count += len(clips)
        if current["version"] > 0 and current["created"] > last_edit:
            last_edit = current["created"]
    updated = max(
        row["created"],
        media_stats["last_media"] or 0.0,
        last_edit,
        job_stats["last_job"] or 0.0,
    )
    return {
        "id": project_id,
        "created": row["created"],
        "updated": updated,
        "settings": settings,
        "video_count": media_stats["video_count"],
        "audio_count": media_stats["audio_count"],
        "media_size": media_stats["media_size"],
        "clip_count": clip_count,
        "edits": edits_summary,
        "output_count": job_stats["output_count"],
        "active_jobs": job_stats["active_jobs"],
        "thumb": f'/api/media/{thumb_row["id"]}/thumb' if thumb_row else None,
    }


@app.get("/api/projects")
def projects():
    with db() as connection:
        items = [
            project_summary(connection, row)
            for row in connection.execute("SELECT * FROM projects ORDER BY created DESC")
        ]
    items.sort(key=lambda item: (item["updated"], item["created"]), reverse=True)
    return items


def check_settings(connection, value, project):
    if not value.name.strip() or len(set(value.formats)) != len(value.formats):
        raise HTTPException(422, "Enter a project name and choose distinct formats")
    if value.music:
        row = one(connection, "media", value.music)
        if row["project"] != project or row["kind"] != "audio" or not row["meta"]:
            raise HTTPException(422, "Choose processed music from this project")
    if value.drone_id:
        drone = connection.execute("SELECT id FROM drones WHERE id=?", (value.drone_id,)).fetchone()
        if not drone:
            raise HTTPException(422, "Selected drone does not exist in the hangar")
    return value.model_dump() | {"name": value.name.strip()}


@app.post("/api/projects", status_code=201)
def create_project(value: edit.Settings):
    project = uid()
    with db(write=True) as connection:
        settings = check_settings(connection, value, project)
        connection.execute("INSERT INTO projects VALUES(?,?,?)", (project, time.time(), pack(settings)))
    return snapshot(project)


@app.get("/api/projects/{project}")
def get_project(project: str):
    return snapshot(project)


def _safe_unlink(path: Path, root: Path):
    try:
        resolved = path.resolve()
        if resolved.is_relative_to(root) and resolved.is_file():
            try:
                resolved.chmod(0o666)
            except OSError:
                pass
            resolved.unlink(missing_ok=True)
    except OSError:
        pass


@app.delete("/api/projects/{project}")
def delete_project(project: str):
    with db(write=True) as connection:
        one(connection, "projects", project)
        running = connection.execute(
            "SELECT COUNT(*) AS n FROM jobs WHERE project=? AND state IN ('running','cancelling')",
            (project,),
        ).fetchone()["n"]
        if running:
            raise HTTPException(409, "Wait for running jobs to finish or cancel them before deleting this project")
        media_rows = [
            dict(row)
            for row in connection.execute("SELECT id, path, referenced FROM media WHERE project=?", (project,)).fetchall()
        ]
        upload_rows = [
            row["id"]
            for row in connection.execute("SELECT id FROM uploads WHERE project=?", (project,)).fetchall()
        ]
        render_rows = [
            row["result"]
            for row in connection.execute(
                "SELECT result FROM jobs WHERE project=? AND kind='render' AND result IS NOT NULL",
                (project,),
            ).fetchall()
        ]
        media_ids = [row["id"] for row in media_rows]
        if media_ids:
            placeholders = ",".join("?" for _ in media_ids)
            connection.execute(f"DELETE FROM finding_reviews WHERE media IN ({placeholders})", media_ids)
            connection.execute(f"DELETE FROM marks WHERE media IN ({placeholders})", media_ids)
            connection.execute(f"DELETE FROM media_analysis WHERE media IN ({placeholders})", media_ids)
            connection.execute(f"DELETE FROM media_flight_events WHERE media IN ({placeholders})", media_ids)
        connection.execute("DELETE FROM jobs WHERE project=?", (project,))
        connection.execute("DELETE FROM uploads WHERE project=?", (project,))
        connection.execute("DELETE FROM edits WHERE project=?", (project,))
        connection.execute("DELETE FROM media WHERE project=?", (project,))
        connection.execute("DELETE FROM projects WHERE id=?", (project,))

    originals_root = (DATA / "originals").resolve()
    cache_root = (DATA / "cache").resolve()
    uploads_root = (DATA / "uploads").resolve()
    outputs_root = (DATA / "outputs").resolve()
    for row in media_rows:
        if not row["referenced"] and row["path"]:
            _safe_unlink(originals_root / row["path"], originals_root)
        media_cache = (cache_root / row["id"]).resolve()
        if media_cache.is_relative_to(cache_root) and media_cache.is_dir():
            shutil.rmtree(media_cache, ignore_errors=True)
    for upload_id in upload_rows:
        _safe_unlink(uploads_root / upload_id, uploads_root)
    for raw_result in render_rows:
        try:
            result = json.loads(raw_result)
        except (TypeError, ValueError):
            continue
        if isinstance(result, dict) and result.get("path"):
            _safe_unlink(DATA / result["path"], outputs_root)
    return {"deleted": project}


@app.put("/api/projects/{project}/settings")
def put_settings(project: str, value: edit.Settings):
    with db(write=True) as connection:
        previous = settings_for(connection, project)
        settings = check_settings(connection, value, project)
        connection.execute("UPDATE projects SET settings=? WHERE id=?", (pack(settings), project))
        if settings["flight_bookends"] and (
            not previous["flight_bookends"] or settings["analysis"] != previous["analysis"]
        ):
            for row in connection.execute(
                """SELECT m.id, m.project, f.result FROM media m LEFT JOIN media_flight_events f ON f.media=m.id
                   WHERE m.project=? AND m.kind='video' AND m.proxy IS NOT NULL""", (project,)
            ).fetchall():
                result = json.loads(row["result"]) if row["result"] else {}
                if result.get("requested_mode") != settings["analysis"] or result.get("warning"):
                    enqueue_media(connection, row, "flight_events", {"mode": settings["analysis"]})
    return snapshot(project)


@app.get("/api/projects/{project}/events")
async def project_events(project: str, request: Request):
    await run_in_threadpool(snapshot, project)

    async def stream():
        previous = None
        last = 0.0
        while not await request.is_disconnected():
            try:
                state = pack(await run_in_threadpool(snapshot, project))
            except HTTPException:
                break
            if state != previous:
                yield f"data: {state}\n\n"
                previous = state
                last = time.monotonic()
            elif time.monotonic() - last > 12:
                yield ": heartbeat\n\n"
                last = time.monotonic()
            await asyncio.sleep(.8)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


def file_kind(name):
    ext = Path(name).suffix.lower()
    if ext in VIDEO:
        return "video"
    if ext in AUDIO:
        return "audio"
    if ext in SIDECARS:
        return "sidecar"
    return None


class UploadRequest(edit.Model):
    name: str = Field(min_length=1, max_length=255)
    size: int = Field(gt=0, le=2**50)
    token: str = Field(min_length=1, max_length=500)


@app.post("/api/projects/{project}/uploads")
def begin_upload(project: str, value: UploadRequest):
    name = value.name.replace("\\", "/").split("/")[-1]
    kind = file_kind(name)
    if not kind or any(ord(char) < 32 for char in name):
        raise HTTPException(422, "Unsupported filename or file type")
    with db(write=True) as connection:
        one(connection, "projects", project)
        existing = connection.execute(
            "SELECT * FROM uploads WHERE project=? AND token=? AND state!='cancelled'", (project, value.token),
        ).fetchone()
        if existing:
            if existing["name"] != name or existing["size"] != value.size:
                raise HTTPException(409, "Upload details changed")
            return dict(existing)
        identifier = uid()
        connection.execute(
            "INSERT INTO uploads(id, project, name, size, token, kind, created) VALUES(?,?,?,?,?,?,?)",
            (identifier, project, name, value.size, value.token, kind, time.time()),
        )
        return dict(one(connection, "uploads", identifier))


def append_chunk(upload, offset, chunk):
    with db(write=True) as connection:
        row = one(connection, "uploads", upload)
        if row["state"] != "open" or row["offset"] != offset:
            raise HTTPException(409, "Refresh the upload offset")
        if offset + len(chunk) > row["size"]:
            raise HTTPException(422, "Chunk exceeds the declared file size")
        partial = DATA / "uploads" / upload
        with partial.open("r+b" if partial.exists() else "w+b") as output:
            output.seek(0, os.SEEK_END)
            if output.tell() < offset:
                raise HTTPException(409, "Stored upload is incomplete")
            output.seek(offset)
            output.write(chunk)
            output.truncate()
            output.flush()
            os.fsync(output.fileno())
        offset += len(chunk)
        connection.execute("UPDATE uploads SET offset=? WHERE id=?", (offset, upload))
    return {"offset": offset}


@app.patch("/api/uploads/{upload}")
async def upload_chunk(upload: str, request: Request, upload_offset: int = Header(ge=0)):
    chunk = bytearray()
    async for block in request.stream():
        if len(chunk) + len(block) > CHUNK:
            raise HTTPException(413, "Use chunks no larger than 8 MiB")
        chunk.extend(block)
    if not chunk:
        raise HTTPException(422, "Empty chunk")
    return await run_in_threadpool(append_chunk, upload, upload_offset, chunk)


@app.get("/api/uploads/{upload}")
def upload_status(upload: str):
    with db() as connection:
        return dict(one(connection, "uploads", upload))


@app.delete("/api/uploads/{upload}")
def cancel_upload(upload: str):
    with db(write=True) as connection:
        row = one(connection, "uploads", upload)
        if row["state"] == "done":
            raise HTTPException(409, "Upload is already complete")
        connection.execute("UPDATE uploads SET state='cancelled' WHERE id=?", (upload,))
    (DATA / "uploads" / upload).unlink(missing_ok=True)
    return {"state": "cancelled"}


def grouping(name, path=None):
    stem = Path(name).stem
    match = re.fullmatch(r"(DJI_\d{14}_\d{4})(?:_D)?[_-](?:part|p)?(\d{1,3})", stem, re.I)
    if match is None:
        match = re.fullmatch(r"(.+?)[ _-]part[ _-]?(\d{1,3})", stem, re.I)
    group = match[1] if match else stem
    if path and Path(path).parent != Path("."):
        group = (Path(path).parent / group).as_posix()
    return group, int(match[2]) if match else 1


def insert_media(connection, identifier, project, name, path, referenced, kind, size, nas_share=None):
    flight, part = grouping(name, path if referenced else None)
    connection.execute(
        """INSERT INTO media(id,project,name,path,referenced,kind,size,created,flight,part,nas_share)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
        (identifier, project, name, path, referenced, kind, size, time.time(), flight, part, nas_share),
    )
    if kind != "sidecar":
        enqueue(connection, project, "prepare", identifier)


@app.post("/api/uploads/{upload}/finish")
def finish_upload(upload: str):
    with db(write=True) as connection:
        row = one(connection, "uploads", upload)
        if row["state"] == "done":
            return public_media(one(connection, "media", upload))
        if row["state"] != "open" or row["offset"] != row["size"]:
            raise HTTPException(409, "Upload is incomplete")
        target = DATA / "originals" / (upload + Path(row["name"]).suffix.lower())
        partial = DATA / "uploads" / upload
        if partial.exists():
            partial.replace(target)
        if not target.is_file() or target.stat().st_size != row["size"]:
            raise HTTPException(409, "Upload bytes are missing")
        target.chmod(0o444)
        insert_media(connection, upload, row["project"], row["name"], target.name, 0, row["kind"], row["size"])
        connection.execute("UPDATE uploads SET state='done' WHERE id=?", (upload,))
        return public_media(one(connection, "media", upload))


def import_root(share: str | None = None) -> Path:
    if not share:
        return IMPORTS
    try:
        return nas.ensure_mounted(share)
    except nas.NasNotFound as exc:
        raise HTTPException(404, str(exc)) from exc
    except nas.NasUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc


def approved_path(relative, root=IMPORTS):
    if Path(relative).is_absolute():
        raise HTTPException(422, "Choose a path inside the import folder")
    resolved = (root / relative).resolve()
    if not resolved.is_relative_to(root):
        raise HTTPException(422, "Choose a path inside the import folder")
    return resolved


@app.get("/api/imports")
def list_imports(folder: str = "", share: str | None = None, share_id: str | None = None):
    active_share = share or share_id or None
    root = import_root(active_share)
    directory = approved_path(folder, root)
    if not directory.is_dir():
        raise HTTPException(404, "Import folder is unavailable")
    try:
        children = list(directory.iterdir())
    except OSError as exc:
        raise HTTPException(503, f"Could not read folder: {exc.strerror or exc}") from exc
    entries = []
    for path in children:
        if path.name.startswith(".") or path.is_symlink():
            continue
        try:
            is_directory = path.is_dir()
            kind = "folder" if is_directory else file_kind(path.name)
            if kind and (is_directory or path.is_file()):
                entries.append({"path": path.relative_to(root).as_posix(), "name": path.name, "kind": kind,
                                "size": 0 if is_directory else path.stat().st_size})
        except OSError:
            continue
    entries.sort(key=lambda item: (item["kind"] != "folder", item["name"].casefold()))
    rel_folder = directory.relative_to(root).as_posix()
    return {"folder": "" if rel_folder == "." else rel_folder, "share": active_share, "entries": entries}


class ImportRequest(edit.Model):
    paths: list[str] = Field(min_length=1, max_length=200)
    share: str | None = None
    share_id: str | None = None


@app.post("/api/projects/{project}/imports")
def import_files(project: str, value: ImportRequest):
    active_share = value.share or value.share_id or None
    root = import_root(active_share)
    paths = {}
    for relative in value.paths:
        path = approved_path(relative, root)
        if not path.is_file() or not file_kind(path.name):
            raise HTTPException(422, "Choose supported files inside the import folder")
        paths[path] = file_kind(path.name)
        if paths[path] == "video":
            try:
                siblings = list(path.parent.iterdir())
            except OSError:
                siblings = []
            for other in siblings:
                try:
                    if other.stem.casefold() == path.stem.casefold() and other.suffix.lower() in SIDECARS and not other.is_symlink() and other.is_file():
                        paths[other] = "sidecar"
                except OSError:
                    continue
    with db(write=True) as connection:
        one(connection, "projects", project)
        for path, kind in paths.items():
            relative = path.relative_to(root).as_posix()
            if active_share:
                exists = connection.execute(
                    "SELECT 1 FROM media WHERE project=? AND referenced=1 AND nas_share=? AND path=?",
                    (project, active_share, relative),
                ).fetchone()
            else:
                exists = connection.execute(
                    "SELECT 1 FROM media WHERE project=? AND referenced=1 AND nas_share IS NULL AND path=?",
                    (project, relative),
                ).fetchone()
            if not exists:
                insert_media(connection, uid(), project, path.name, relative, 1, kind, path.stat().st_size, nas_share=active_share)
    return snapshot(project)


def artifact(path, media_type, download=None):
    root = DATA.resolve()
    absolute = (root / path).resolve()
    if not absolute.is_relative_to(root) or not absolute.is_file():
        raise HTTPException(404, "Artifact is unavailable")
    return FileResponse(absolute, media_type=media_type, filename=download)


@app.get("/api/media/{media}/{kind}")
def serve_media(media: str, kind: Literal["proxy", "thumb"]):
    with db() as connection:
        row = one(connection, "media", media)
        path = row[kind]
    if not path:
        raise HTTPException(404, "Media is still being prepared")
    media_type = "image/jpeg" if kind == "thumb" else "audio/mp4" if row["kind"] == "audio" else "video/mp4"
    return artifact(path, media_type)


@app.get("/api/media/{media}/moments/{moment}")
def moment_thumb(media: str, moment: str):
    table, field = ("media_flight_events", "events") if moment.startswith("flight-") else ("media_analysis", "moments")
    with db() as connection:
        row = connection.execute(f"SELECT result FROM {table} WHERE media=?", (media,)).fetchone()
    options = json.loads(row["result"])[field] if row else []
    path = next((option["thumb"] for option in options if option["id"] == moment and option.get("thumb")), None)
    if not path:
        raise HTTPException(404, "Thumbnail is unavailable")
    return artifact(path, "image/jpeg")


class FindingCorrection(edit.Model):
    rejected: bool = False
    label: str | None = Field(default=None, max_length=80)
    description: str | None = Field(default=None, max_length=250)
    in_us: int | None = Field(default=None, ge=0)
    out_us: int | None = Field(default=None, ge=0)
    event: Literal["takeoff", "landing", "crash"] | None = None
    event_us: int | None = Field(default=None, ge=0)


def review_target(connection, project, media, finding):
    source = one(connection, "media", media)
    if source["project"] != project or not source["proxy"]:
        raise HTTPException(404, "Recording not found")
    table, field = ("media_flight_events", "events") if finding.startswith("flight-") else ("media_analysis", "moments")
    row = connection.execute(f"SELECT result FROM {table} WHERE media=?", (media,)).fetchone()
    options = json.loads(row["result"])[field] if row else []
    item = next((option for option in options if review.key(option) == finding), None)
    if item is None:
        raise HTTPException(409, "Analysis has changed. Reopen this finding to review it.")
    return source, item


@app.put("/api/projects/{project}/findings/{media}/{finding}")
def correct_finding(project: str, media: str, finding: str, value: FindingCorrection):
    with db(write=True) as connection:
        source, item = review_target(connection, project, media, finding)
        if not value.rejected:
            duration = json.loads(source["meta"])["duration_us"]
            if value.in_us is None or value.out_us is None or value.out_us - value.in_us < edit.MIN_CLIP or value.out_us > duration:
                raise HTTPException(422, "Choose a range of at least 0.1 seconds within the recording")
            value.description = (value.description or "").strip()
            if item.get("event"):
                if not value.event or value.event_us is None or not value.in_us <= value.event_us < value.out_us:
                    raise HTTPException(422, "Place the flight event within the corrected range")
                value.label = value.event.capitalize()
            else:
                value.label = (value.label or "").strip()
                if not value.label or value.event or value.event_us is not None:
                    raise HTTPException(422, "Enter a label for this moment")
            if not value.description:
                value.description = value.label
        connection.execute(
            """INSERT INTO finding_reviews(media, fingerprint, finding, correction) VALUES(?,?,?,?)
            ON CONFLICT(media, fingerprint, finding) DO UPDATE SET correction=excluded.correction""",
            (media, source["fingerprint"], finding, pack(value.model_dump())),
        )
    return snapshot(project)


@app.delete("/api/projects/{project}/findings/{media}/{finding}")
def reset_finding(project: str, media: str, finding: str):
    with db(write=True) as connection:
        source, _ = review_target(connection, project, media, finding)
        connection.execute("DELETE FROM finding_reviews WHERE media=? AND fingerprint=? AND finding=?",
                           (media, source["fingerprint"], finding))
    return snapshot(project)


class MediaSettings(edit.Model):
    flight: str = Field(min_length=1, max_length=320)
    part: int = Field(ge=1, le=10000)
    treatment: Literal["auto", "sdr", "log"] = "auto"
    stabilization: Literal["none", "already_stabilized"] = "none"


@app.put("/api/media/{media}")
def change_media(media: str, value: MediaSettings):
    with db(write=True) as connection:
        row = one(connection, "media", media)
        if row["kind"] != "video":
            raise HTTPException(422, "Choose a video")
        connection.execute(
            "UPDATE media SET flight=?, part=?, treatment=?, stabilization=? WHERE id=?",
            (value.flight, value.part, value.treatment, value.stabilization, media),
        )
        if row["treatment"] != value.treatment:
            enqueue_media(connection, row, "prepare", {"refresh": True})
    return {"ok": True}


class MarkPriority(edit.Model):
    priority: Literal["normal", "high"] = "normal"


class Mark(MarkPriority):
    media: str
    kind: Literal["favorite", "exclude", "point", "range"]
    start_us: int = Field(ge=0)
    end_us: int = Field(ge=0)


@app.post("/api/projects/{project}/marks")
def mark_range(project: str, value: Mark):
    with db(write=True) as connection:
        row = one(connection, "media", value.media)
        if row["project"] != project or row["kind"] != "video" or not row["meta"] or not row["proxy"]:
            raise HTTPException(422, "Choose a prepared video")
        duration = json.loads(row["meta"])["duration_us"]
        if value.kind == "point":
            if value.start_us != value.end_us or value.start_us >= duration or duration < edit.MIN_CLIP:
                raise HTTPException(422, "Mark a point within the source footage")
        elif value.end_us - value.start_us < edit.MIN_CLIP or value.end_us > duration:
            raise HTTPException(422, "Mark a valid source range")
        if value.kind == "exclude" and value.priority != "normal":
            raise HTTPException(422, "Excluded ranges cannot have a priority")
        identifier = uid()
        connection.execute(
            "INSERT INTO marks(id, media, kind, start_us, end_us, priority) VALUES(?,?,?,?,?,?)",
            (identifier, value.media, value.kind, value.start_us, value.end_us, value.priority),
        )
    return {"id": identifier, **value.model_dump()}


@app.patch("/api/marks/{mark}")
def prioritize_mark(mark: str, value: MarkPriority):
    with db(write=True) as connection:
        row = one(connection, "marks", mark)
        if row["kind"] == "exclude":
            raise HTTPException(422, "Excluded ranges cannot have a priority")
        connection.execute("UPDATE marks SET priority=? WHERE id=?", (value.priority, mark))
        return dict(row) | {"priority": value.priority}


@app.delete("/api/marks/{mark}")
def unmark(mark: str):
    with db(write=True) as connection:
        connection.execute("DELETE FROM marks WHERE id=?", (mark,))
    return {"ok": True}


class MediaJob(edit.Model):
    media: str | None = None
    kind: Literal["prepare", "analyze", "flight_events"] = "analyze"


@app.post("/api/projects/{project}/jobs")
def media_job(project: str, value: MediaJob):
    with db(write=True) as connection:
        settings = settings_for(connection, project)
        rows = [one(connection, "media", value.media)] if value.media else connection.execute(
            "SELECT * FROM media WHERE project=? AND kind='video'", (project,)
        ).fetchall()
        jobs = []
        for row in rows:
            if row["project"] != project or row["kind"] == "sidecar":
                raise HTTPException(422, "Choose a supported file from this project")
            if value.kind in ("analyze", "flight_events") and (row["kind"] != "video" or not row["proxy"]):
                continue
            args = {"refresh": True} if value.kind == "prepare" else {"mode": settings["analysis"]}
            jobs.append(enqueue_media(connection, row, value.kind, args))
            if value.kind == "analyze" and settings["flight_bookends"]:
                jobs.append(enqueue_media(connection, row, "flight_events", args))
        if not jobs:
            raise HTTPException(409, "Prepare a video before analyzing it")
    return {"jobs": jobs}


@app.post("/api/jobs/{job}/cancel")
def cancel_job(job: str):
    with db(write=True) as connection:
        row = one(connection, "jobs", job)
        if row["state"] in ("queued", "running"):
            state = "cancelled" if row["state"] == "queued" else "cancelling"
            connection.execute("UPDATE jobs SET state=?, message=?, updated=? WHERE id=?", (state, state.title(), time.time(), job))
    return {"ok": True}


@app.post("/api/jobs/{job}/retry")
def retry_job(job: str):
    with db(write=True) as connection:
        row = one(connection, "jobs", job)
        if row["state"] not in ("failed", "cancelled"):
            raise HTTPException(409, "Retry is available for failed or cancelled jobs")
        args = json.loads(row["args"])
        if row["media"]:
            identifier = enqueue_media(connection, one(connection, "media", row["media"]), row["kind"], args)
        else:
            identifier = enqueue(connection, row["project"], row["kind"], args=args)
    return {"id": identifier}


class SaveEdit(edit.Model):
    base_version: int = Field(ge=0)
    clips: list[edit.Clip] = Field(max_length=150)
    label: str = Field(default="Manual edit", min_length=1, max_length=100)


def expect_version(connection, project, format, version):
    settings_for(connection, project)
    current = edit.current(connection, project, format)
    if current["version"] != version:
        raise HTTPException(409, "This edit has a newer version. Reload the latest timeline before saving.")
    return current


def save_edit(connection, project, format, previous, clips, label):
    try:
        return edit.save(connection, project, format, previous, clips, label)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.put("/api/projects/{project}/edits/{format}")
def put_edit(project: str, format: edit.Format, value: SaveEdit):
    with db(write=True) as connection:
        expect_version(connection, project, format, value.base_version)
        return save_edit(connection, project, format, value.base_version, [clip.model_dump() for clip in value.clips], value.label)


@app.get("/api/projects/{project}/edits/{format}/versions")
def versions(project: str, format: edit.Format):
    with db() as connection:
        one(connection, "projects", project)
        rows = connection.execute(
            "SELECT * FROM edits WHERE project=? AND format=? ORDER BY version DESC", (project, format)
        ).fetchall()
    return [decoded(row, "clips") for row in rows]


class DraftRequest(edit.Model):
    base_version: int = Field(ge=0)
    clip: str | None = None
    alternative: str | None = None


@app.get("/api/projects/{project}/edits/{format}/alternatives/{clip}")
def alternatives(project: str, format: edit.Format, clip: str):
    with db() as connection:
        settings = settings_for(connection, project)
        clips = edit.current(connection, project, format)["clips"]
        selected = next((item for item in clips if item["id"] == clip), None)
        if not selected:
            raise HTTPException(404, "Save this clip before requesting alternatives")
        if selected["locked"]:
            raise HTTPException(409, "Unlock this clip to replace it")
        options = edit.candidates(connection, project, manual=settings["workflow"] == "manual")
        return edit.replacements(options, settings, format, selected, clips)


@app.post("/api/projects/{project}/edits/{format}/draft")
def generate(project: str, format: edit.Format, value: DraftRequest):
    with db(write=True) as connection:
        previous = expect_version(connection, project, format, value.base_version)
        settings = settings_for(connection, project)
        bookends = settings["flight_bookends"] and not value.clip
        if bookends and connection.execute(
            "SELECT 1 FROM jobs WHERE project=? AND kind='flight_events' AND state IN ('queued','running')", (project,)
        ).fetchone():
            raise HTTPException(409, "Flight event scanning is in progress. See Activity.")
        manual = settings["workflow"] == "manual"
        options = edit.candidates(connection, project, include_events=bookends, manual=manual)
        if manual and not any(option.get("mark_id") for option in options):
            raise HTTPException(409, "Mark a usable point or range in prepared footage before generating a manual draft")
        if not options:
            raise HTTPException(409, "Analyze a recording or mark a favorite before generating an edit")
        existing = previous["clips"]
        if value.clip:
            selected = next((item for item in existing if item["id"] == value.clip and not item["locked"]), None)
            if not selected:
                raise HTTPException(409, "Select a saved, unlocked clip")
            possible = edit.replacements(options, settings, format, selected, existing)
            choice = next((item for item in possible if not value.alternative or item["id"] == value.alternative), None)
            if not choice:
                raise HTTPException(409, "No unused candidate fits this section's duration")
            replacement = edit.make_clip(choice, selected["out_us"] - selected["in_us"], format)
            replacement.update(id=selected["id"], speed=selected["speed"], gain=selected["gain"])
            clips = [replacement if item["id"] == selected["id"] else item for item in existing]
        else:
            clips = edit.draft(options, settings, format, existing)
        if not clips:
            raise HTTPException(409, "No usable intervals are available")
        version = save_edit(connection, project, format, value.base_version, clips, "Replaced section" if value.clip else "Suggested edit")
        if bookends:
            version["bookends"] = {
                "takeoff": bool(edit.placed_flight_event(version["clips"][0], options, {"takeoff"})),
                "ending": edit.placed_flight_event(version["clips"][-1], options, {"landing", "crash"}),
            }
        return version


class RenderRequest(edit.Model):
    base_version: int = Field(ge=1)
    preset: Literal["1080p", "4k", "preview"] = "1080p"
    clip: str | None = None


@app.post("/api/projects/{project}/edits/{format}/render")
def render(project: str, format: edit.Format, value: RenderRequest):
    with db(write=True) as connection:
        current = expect_version(connection, project, format, value.base_version)
        settings = settings_for(connection, project)
        if format == "portrait" and value.preset == "4k":
            raise HTTPException(422, "Portrait exports use 1080 × 1920")
        if value.clip and value.preset != "preview":
            raise HTTPException(422, "Select a preview to render a single shot")
        clips = [clip for clip in current["clips"] if not value.clip or clip["id"] == value.clip]
        if not clips:
            raise HTTPException(422, "Add clips before rendering")
        media = edit.catalog(connection, project)
        args = {"format": format, "preset": value.preset, "version": current["version"],
                "clips": clips, "media": {key: media[key] for key in {clip["media"] for clip in clips}},
                "music": media[settings["music"]] if settings["music"] else None,
                "music_level": settings["music_level"], "project_name": settings["name"]}
        return {"id": enqueue(connection, project, "render", args=args)}


@app.get("/api/outputs/{job}")
def output(job: str, download: bool = False):
    with db() as connection:
        row = one(connection, "jobs", job)
        if row["state"] != "done" or row["kind"] != "render":
            raise HTTPException(404, "Output is not ready")
        result = json.loads(row["result"])
    return artifact(result["path"], "video/mp4", result["name"] if download else None)


if (WEB / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=WEB / "assets"), name="assets")


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(WEB / "index.html")
