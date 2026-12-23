import asyncio
import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from fpv import db, hangar


class BlackboxStorageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="fpv-blackbox-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        for target in (patch.object(db, "DATA", self.root),
                       patch.object(db, "NAS_ROOT", self.root / "nas"),
                       patch.object(hangar, "DATA", self.root)):
            target.start()
            self.addCleanup(target.stop)
        db.initialize()
        app = FastAPI()
        app.include_router(hangar.router)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        response = self.client.post("/api/hangar/drones", json={"name": "Test quad"})
        self.assertEqual(response.status_code, 201, response.text)
        self.drone_id = response.json()["id"]
        self.url = f"/api/hangar/drones/{self.drone_id}/blackbox"
        self.data = (b"H Product:Blackbox flight data recorder by Nicholas Sherlock\n"
                     b"H Firmware type:Betaflight\nH Firmware revision:Betaflight 4.5.2\n"
                     b"H Craft name:Test quad\nH Log start datetime:2026-12-23T12:00:00\n"
                     b"I\x00\x01\x02")

    def upload(self, **headers):
        return self.client.post(self.url, params={"filename": "flight.bbl"}, content=self.data,
                                headers={"X-Expected-Size": str(len(self.data)),
                                         "X-Expected-Sha256": hashlib.sha256(self.data).hexdigest(), **headers})

    def test_roundtrip_metadata_edit_and_delete(self):
        response = self.upload()
        self.assertEqual(response.status_code, 201, response.text)
        log = response.json()
        self.assertEqual(log["size"], len(self.data))
        self.assertEqual(log["sha256"], hashlib.sha256(self.data).hexdigest())
        self.assertEqual(log["firmware"], "Betaflight 4.5.2")
        self.assertEqual(log["craft_name"], "Test quad")
        self.assertEqual(log["sessions"], 1)
        self.assertNotIn("stored_path", log)
        self.assertEqual(self.client.get(log["download_url"]).content, self.data)
        changed = self.client.patch(f'/api/hangar/blackbox/{log["id"]}', json={"filename": "renamed.bbl", "notes": "Tune"})
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(changed.json()["notes"], "Tune")
        drone = self.client.get(f"/api/hangar/drones/{self.drone_id}").json()
        self.assertEqual(drone["blackbox_count"], 1)
        self.assertEqual(len(drone["blackbox_logs"]), 1)
        self.assertEqual(self.client.delete(f'/api/hangar/blackbox/{log["id"]}').status_code, 200)
        self.assertEqual(list((self.root / "hangar/blackbox").iterdir()), [])
        self.assertEqual(self.client.get(log["download_url"]).status_code, 404)

    def test_mismatch_and_empty_uploads_leave_no_files(self):
        for headers in ({"X-Expected-Size": "1"}, {"X-Expected-Sha256": "0" * 64}):
            response = self.upload(**headers)
            self.assertEqual(response.status_code, 422, response.text)
            self.assertEqual(list((self.root / "hangar/blackbox").iterdir()), [])
        self.assertEqual(self.client.post(self.url, content=b"").status_code, 422)
        self.assertEqual(list((self.root / "hangar/blackbox").iterdir()), [])

    def test_deleting_drone_removes_archived_file(self):
        log = self.upload().json()
        self.assertEqual(self.client.delete(f"/api/hangar/drones/{self.drone_id}").status_code, 200)
        self.assertEqual(self.client.get(log["download_url"]).status_code, 404)
        self.assertEqual(list((self.root / "hangar/blackbox").iterdir()), [])

    def test_header_parse_failure_removes_final_file(self):
        with patch.object(hangar, "parse_blackbox_headers", side_effect=OSError("Read failed")):
            with self.assertRaisesRegex(OSError, "Read failed"):
                self.upload()
        self.assertEqual(list((self.root / "hangar/blackbox").iterdir()), [])

    def test_cancelled_upload_removes_partial_file(self):
        class CancelledRequest:
            async def stream(self):
                yield b"partial upload"
                raise asyncio.CancelledError()

        with self.assertRaises(asyncio.CancelledError):
            asyncio.run(hangar.upload_blackbox(self.drone_id, CancelledRequest(),
                                               x_expected_size=None, x_expected_sha256=None))
        self.assertEqual(list((self.root / "hangar/blackbox").iterdir()), [])

    def test_cancelled_header_parse_removes_final_file(self):
        class Request:
            async def stream(self):
                yield b"uploaded data"

        with patch.object(hangar, "run_in_threadpool", new=AsyncMock(side_effect=asyncio.CancelledError())):
            with self.assertRaises(asyncio.CancelledError):
                asyncio.run(hangar.upload_blackbox(self.drone_id, Request(),
                                                   x_expected_size=None, x_expected_sha256=None))
        self.assertEqual(list((self.root / "hangar/blackbox").iterdir()), [])

    def test_long_filenames_keep_their_extension(self):
        for name, extension in (("a" * 250 + ".bbl", ".bbl"), ("a" * 250, ".bbl"),
                                ("a" * 250 + ".bfl", ".bfl")):
            safe = hangar._safe_blackbox_name(name, "Test")
            self.assertEqual(len(safe), 180)
            self.assertTrue(safe.endswith(extension))


if __name__ == "__main__":
    unittest.main()
