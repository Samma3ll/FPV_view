import fcntl
import json
import signal
import subprocess
import tempfile
import time
import traceback
from threading import Event

from . import analysis, flight_events, media, nas
from .db import DATA, db, decoded, enqueue, enqueue_media, initialize, pack

STOP = Event()


class Cancelled(Exception):
    pass


class Interrupted(Exception):
    pass


class Control:
    def __init__(self, job):
        self.job = job
        self.last_check = 0.
        self.last_update = 0.

    def check(self, force=False):
        if STOP.is_set():
            raise Interrupted()
        now = time.monotonic()
        if force or now - self.last_check > .25:
            with db() as connection:
                row = connection.execute("SELECT state FROM jobs WHERE id=?", (self.job,)).fetchone()
            self.last_check = now
            if not row or row["state"] != "running":
                raise Cancelled()

    def update(self, progress, message):
        self.check()
        now = time.monotonic()
        if now - self.last_update > .35:
            with db(write=True) as connection:
                connection.execute(
                    """UPDATE jobs SET progress=MAX(progress,?), message=?, updated=? WHERE id=? AND state='running'""",
                    (min(.999, progress), message, time.time(), self.job),
                )
            self.last_update = now


def claim():
    with db(write=True) as connection:
        row = connection.execute("SELECT * FROM jobs WHERE state='queued' ORDER BY created LIMIT 1").fetchone()
        if not row:
            return None
        connection.execute("UPDATE jobs SET state='running', message='Starting', updated=? WHERE id=?", (time.time(), row["id"]))
        return decoded(row, "args")


def terminal(job, state, message, error=None):
    with db(write=True) as connection:
        row = connection.execute("SELECT state FROM jobs WHERE id=?", (job,)).fetchone()
        if not row:
            return
        if row["state"] == "cancelling":
            state, message, error = "cancelled", "Cancelled", None
        connection.execute(
            "UPDATE jobs SET state=?, message=?, error=?, progress=0, updated=? WHERE id=?",
            (state, message, error, time.time(), job),
        )


def execute(job):
    control = Control(job["id"])
    args = job["args"]
    with db() as connection:
        row = connection.execute("SELECT * FROM media WHERE id=?", (job["media"],)).fetchone()
        item = decoded(row, "meta") if row else None
        settings = json.loads(connection.execute("SELECT settings FROM projects WHERE id=?", (job["project"],)).fetchone()[0])
        motion_result = connection.execute(
            "SELECT result FROM media_analysis WHERE media=?", (job["media"],),
        ).fetchone() if job["kind"] == "flight_events" else None
    with tempfile.TemporaryDirectory(prefix=f'job-{job["id"]}-', dir=DATA / "cache") as directory:
        from pathlib import Path
        work = Path(directory)
        needed_shares = set()
        if item and item.get("nas_share"):
            needed_shares.add(item["nas_share"])
        if job["kind"] == "render":
            for entry in args.get("media", {}).values():
                if entry.get("nas_share"):
                    needed_shares.add(entry["nas_share"])
            if args.get("music") and args["music"].get("nas_share"):
                needed_shares.add(args["music"]["nas_share"])
        if needed_shares:
            control.update(.005, "Connecting to NAS share")
            for share_id in sorted(needed_shares):
                nas.ensure_mounted(share_id)
        if job["kind"] == "prepare":
            meta, fingerprint, size, proxy, thumb = media.prepare(item, settings, control, work)
            result = {"duration_us": meta["duration_us"], "encoder": meta.get("encoder")}
        elif job["kind"] == "analyze":
            if not item["proxy"] or not item["fingerprint"]:
                raise ValueError("Prepare the recording before analysis")
            observation = analysis.analyze(item, args.get("mode", settings["analysis"]), control, work)
            result = {"mode": observation["mode"], "count": len(observation["moments"]), "warning": observation["warning"],
                      "motion_source": observation["motion_source"]}
        elif job["kind"] == "flight_events":
            if not item["proxy"] or not item["fingerprint"]:
                raise ValueError("Prepare the recording before scanning flight events")
            moments = json.loads(motion_result["result"])["moments"] if motion_result else []
            observation = flight_events.scan(item, args.get("mode", settings["analysis"]), moments, control, work)
            result = {"mode": observation["mode"], "count": len(observation["events"]), "warning": observation["warning"]}
        else:
            result = media.render(args, control, work, job["id"])
        control.check(force=True)
        with db(write=True) as connection:
            if connection.execute("SELECT state FROM jobs WHERE id=?", (job["id"],)).fetchone()[0] != "running":
                raise Cancelled()
            if job["kind"] == "prepare":
                connection.execute(
                    "UPDATE media SET meta=?, fingerprint=?, size=?, proxy=?, thumb=? WHERE id=?",
                    (pack(meta), fingerprint, size, proxy, thumb, item["id"]),
                )
                if fingerprint != item["fingerprint"] or (item["meta"] or {}).get("treatment") != item["treatment"]:
                    connection.execute("DELETE FROM media_analysis WHERE media=?", (item["id"],))
                    connection.execute("DELETE FROM media_flight_events WHERE media=?", (item["id"],))
                treatment = connection.execute("SELECT treatment FROM media WHERE id=?", (item["id"],)).fetchone()[0]
                if treatment != item["treatment"]:
                    enqueue(connection, job["project"], "prepare", item["id"], {"refresh": True})
                else:
                    latest_settings = json.loads(connection.execute("SELECT settings FROM projects WHERE id=?", (job["project"],)).fetchone()[0])
                    if item["kind"] == "video" and latest_settings.get("flight_bookends") and not connection.execute(
                        "SELECT 1 FROM media_flight_events WHERE media=?", (item["id"],),
                    ).fetchone():
                        enqueue_media(connection, item, "flight_events", {"mode": latest_settings["analysis"]})
            elif job["kind"] == "analyze":
                connection.execute("INSERT OR REPLACE INTO media_analysis VALUES(?,?)", (item["id"], pack(observation)))
            elif job["kind"] == "flight_events":
                connection.execute("INSERT OR REPLACE INTO media_flight_events VALUES(?,?)", (item["id"], pack(observation)))
            message = result.get("warning")
            if not message:
                if job["kind"] == "flight_events":
                    count = result["count"]
                    message = f'{count} flight {"event" if count == 1 else "events"} found'
                elif job["kind"] == "analyze":
                    message = {
                        "dji_orientation": "Analysis ready · DJI motion + video",
                        "mixed": "Analysis ready · DJI motion where available",
                        "video": "Analysis ready · Video motion",
                    }[result["motion_source"]]
                else:
                    message = {"prepare": "Media ready", "render": "MP4 ready"}[job["kind"]]
            connection.execute(
                "UPDATE jobs SET state='done', progress=1, message=?, result=?, updated=? WHERE id=?",
                (message, pack(result), time.time(), job["id"]),
            )
            if job["kind"] == "flight_events":
                latest_settings = json.loads(connection.execute("SELECT settings FROM projects WHERE id=?", (job["project"],)).fetchone()[0])
                if latest_settings.get("flight_bookends") and latest_settings["analysis"] != observation["requested_mode"]:
                    enqueue_media(connection, item, "flight_events", {"mode": latest_settings["analysis"]})


def recover():
    with db(write=True) as connection:
        connection.execute(
            "UPDATE jobs SET state='queued', progress=0, message='Requeued after worker restart' WHERE state='running'"
        )
        connection.execute("UPDATE jobs SET state='cancelled', message='Cancelled' WHERE state='cancelling'")
    # A worker killed mid-render may have left temporary segments. Only the lock owner cleans them up.
    for path in (DATA / "cache").glob("job-*"):
        if path.is_dir() and not path.is_symlink():
            import shutil
            shutil.rmtree(path)


def main():
    initialize()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: STOP.set())
    with (DATA / "worker.lock").open("a") as lock:
        while not STOP.is_set():
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                STOP.wait(1)
        if STOP.is_set():
            return
        recover()
        nas.start_auto_mount()
        print("FPV worker ready", flush=True)
        while not STOP.is_set():
            job = claim()
            if not job:
                STOP.wait(.45)
                continue
            print(f'{job["kind"]} {job["id"]}', flush=True)
            try:
                execute(job)
            except Cancelled:
                terminal(job["id"], "cancelled", "Cancelled")
            except Interrupted:
                terminal(job["id"], "queued", "Requeued after worker stop")
            except Exception as exc:
                traceback.print_exc()
                error = exc.stderr.decode(errors="replace").strip() if isinstance(exc, subprocess.CalledProcessError) else str(exc)
                terminal(job["id"], "failed", "Failed", error[-1900:] or type(exc).__name__)


if __name__ == "__main__":
    main()
