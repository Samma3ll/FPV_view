import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from fpv import api, db


class ProjectManagementTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="fpv-projects-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.imports = self.root / "imports"
        self.imports.mkdir(parents=True, exist_ok=True)
        for target in (
            patch.object(db, "DATA", self.root),
            patch.object(db, "IMPORTS", self.imports),
            patch.object(db, "NAS_ROOT", self.root / "nas"),
            patch.object(api, "DATA", self.root),
            patch.object(api, "IMPORTS", self.imports),
        ):
            target.start()
            self.addCleanup(target.stop)
        db.initialize()
        self.client = TestClient(api.app, base_url="http://localhost")
        self.addCleanup(self.client.close)

    def create_project(self, name="Test Flight", **extra):
        payload = {"name": name, **extra}
        res = self.client.post("/api/projects", json=payload)
        self.assertEqual(res.status_code, 201, res.text)
        return res.json()

    def test_project_list_includes_summary_metadata_and_orders_by_updated(self):
        first = self.create_project("Older Project")
        time.sleep(0.01)
        second = self.create_project("Newer Project", workflow="manual")

        # Add media, thumb, and a completed render job to the first project so its updated timestamp jumps ahead
        now = time.time() + 10
        with db.db(write=True) as conn:
            conn.execute(
                """INSERT INTO media(id, project, name, path, referenced, kind, size, created, proxy, thumb, flight, part)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                ("m1", first["id"], "clip1.mp4", "m1.mp4", 0, "video", 123456, now, "cache/m1/p.mp4", "cache/m1/t.jpg", "clip1", 1),
            )
            conn.execute(
                """INSERT INTO jobs(id, project, media, kind, args, state, progress, message, result, created, updated)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                ("j1", first["id"], None, "render", "{}", "done", 1.0, "MP4 ready", json.dumps({"path": "outputs/out.mp4"}), now, now),
            )

        listed = self.client.get("/api/projects")
        self.assertEqual(listed.status_code, 200, listed.text)
        items = listed.json()
        self.assertEqual([item["id"] for item in items], [first["id"], second["id"]])
        summary = items[0]
        self.assertEqual(summary["video_count"], 1)
        self.assertEqual(summary["media_size"], 123456)
        self.assertEqual(summary["output_count"], 1)
        self.assertEqual(summary["active_jobs"], 0)
        self.assertEqual(summary["thumb"], "/api/media/m1/thumb")

    def test_delete_project_cleans_db_and_owned_files_without_touching_imports(self):
        project = self.create_project("Delete Me")
        pid = project["id"]

        uploaded_original = self.root / "originals" / "m_up.mp4"
        uploaded_original.write_bytes(b"uploaded")
        uploaded_original.chmod(0o444)

        referenced_import = self.imports / "keep_me.mp4"
        referenced_import.write_bytes(b"original-in-imports")

        cache_dir = self.root / "cache" / "m_up"
        cache_dir.mkdir(parents=True, exist_ok=True)
        (cache_dir / "proxy.mp4").write_bytes(b"proxy")

        partial_upload = self.root / "uploads" / "u1"
        partial_upload.write_bytes(b"partial")

        render_output = self.root / "outputs" / "final.mp4"
        render_output.write_bytes(b"rendered")

        now = time.time()
        with db.db(write=True) as conn:
            conn.execute(
                """INSERT INTO media(id, project, name, path, referenced, kind, size, created, flight, part)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                ("m_up", pid, "up.mp4", "m_up.mp4", 0, "video", 8, now, "up", 1),
            )
            conn.execute(
                """INSERT INTO media(id, project, name, path, referenced, kind, size, created, flight, part)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                ("m_ref", pid, "keep_me.mp4", "keep_me.mp4", 1, "video", 19, now, "keep_me", 1),
            )
            conn.execute(
                "INSERT INTO uploads(id, project, name, size, token, kind, offset, state, created) VALUES(?,?,?,?,?,?,?,?,?)",
                ("u1", pid, "part.mp4", 100, "tok", "video", 7, "open", now),
            )
            conn.execute(
                "INSERT INTO marks(id, media, kind, start_us, end_us, priority) VALUES(?,?,?,?,?,?)",
                ("k1", "m_up", "favorite", 0, 1000000, "normal"),
            )
            conn.execute(
                "INSERT INTO media_analysis(media, result) VALUES(?,?)",
                ("m_up", json.dumps({"moments": []})),
            )
            conn.execute(
                "INSERT INTO jobs(id, project, media, kind, args, state, progress, message, result, created, updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                ("j_done", pid, None, "render", "{}", "done", 1.0, "MP4 ready", json.dumps({"path": "outputs/final.mp4"}), now, now),
            )
            conn.execute(
                "INSERT INTO edits(project, format, version, label, clips, created) VALUES(?,?,?,?,?,?)",
                (pid, "landscape", 1, "Manual edit", "[]", now),
            )

        deleted = self.client.delete(f"/api/projects/{pid}")
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertEqual(deleted.json(), {"deleted": pid})
        self.assertEqual(self.client.get(f"/api/projects/{pid}").status_code, 404)

        self.assertFalse(uploaded_original.exists())
        self.assertFalse(cache_dir.exists())
        self.assertFalse(partial_upload.exists())
        self.assertFalse(render_output.exists())
        self.assertTrue(referenced_import.exists())

    def test_delete_project_rejects_when_job_is_running(self):
        project = self.create_project("Busy Project")
        pid = project["id"]
        now = time.time()
        with db.db(write=True) as conn:
            conn.execute(
                "INSERT INTO jobs(id, project, media, kind, args, state, progress, message, created, updated) VALUES(?,?,?,?,?,?,?,?,?,?)",
                ("j_run", pid, None, "render", "{}", "running", 0.5, "Rendering", now, now),
            )

        res = self.client.delete(f"/api/projects/{pid}")
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(self.client.get(f"/api/projects/{pid}").status_code, 200)


if __name__ == "__main__":
    unittest.main()
