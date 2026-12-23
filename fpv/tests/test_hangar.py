import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from fpv import db, hangar


class HangarElectronicsAndAutolinkTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="fpv-hangar-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        for target in (
            patch.object(db, "DATA", self.root),
            patch.object(db, "NAS_ROOT", self.root / "nas"),
            patch.object(hangar, "DATA", self.root),
        ):
            target.start()
            self.addCleanup(target.stop)
        db.initialize()
        app = FastAPI()
        app.include_router(hangar.router)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def test_create_drone_tracks_electronics_per_piece_and_motors_in_bulk(self):
        response = self.client.post(
            "/api/hangar/drones",
            json={
                "name": 'Apex 5" Freestyle',
                "specs": {
                    "fc": "SpeedyBee F7 V3",
                    "fc_target": "SPEEDYBEEF7V3",
                    "motors": "Xing2 2207 1855KV",
                    "vtx": "DJI O3 Air Unit",
                    "camera": "DJI O3",
                },
            },
        )
        self.assertEqual(response.status_code, 201, response.text)
        drone = response.json()

        # Motors created as bulk consumable
        self.assertEqual(drone["consumable_count"], 1)
        consumables = self.client.get("/api/hangar/consumables").json()
        self.assertEqual(len(consumables), 1)
        self.assertEqual(consumables[0]["category"], "Motors")
        self.assertEqual(consumables[0]["name"], "Xing2 2207 1855KV")
        self.assertEqual(consumables[0]["drone_ids"], [drone["id"]])

        # FC, VTX, Camera created as individual tracked electronics
        self.assertEqual(drone["electronic_count"], 3)
        self.assertEqual(len(drone["electronics"]), 3)
        by_kind = {item["kind"]: item for item in drone["electronics"]}
        self.assertEqual(set(by_kind.keys()), {"fc", "vtx", "camera"})
        self.assertEqual(by_kind["fc"]["name"], "SpeedyBee F7 V3")
        self.assertEqual(by_kind["fc"]["spec"], "SPEEDYBEEF7V3")
        self.assertEqual(by_kind["fc"]["state"], "good")
        self.assertEqual(by_kind["fc"]["drone_id"], drone["id"])
        self.assertEqual(by_kind["vtx"]["name"], "DJI O3 Air Unit")
        self.assertEqual(by_kind["camera"]["name"], "DJI O3")

    def test_second_drone_gets_separate_electronics_pieces_but_shares_bulk_motors(self):
        payload_specs = {
            "fc": "SpeedyBee F7 V3",
            "motors": "Xing2 2207 1855KV",
            "vtx": "DJI O3 Air Unit",
            "camera": "DJI O3",
        }
        first = self.client.post("/api/hangar/drones", json={"name": "Quad One", "specs": payload_specs}).json()
        second = self.client.post("/api/hangar/drones", json={"name": "Quad Two", "specs": payload_specs}).json()

        # Motors consumable is shared (1 SKU linked to both drones)
        consumables = self.client.get("/api/hangar/consumables").json()
        self.assertEqual(len(consumables), 1)
        self.assertEqual(set(consumables[0]["drone_ids"]), {first["id"], second["id"]})

        # Electronics are tracked individually (6 pieces total: 3 per drone)
        electronics = self.client.get("/api/hangar/electronics").json()
        self.assertEqual(len(electronics), 6)
        fcs = [e for e in electronics if e["kind"] == "fc"]
        self.assertEqual(len(fcs), 2)
        self.assertEqual({e["drone_id"] for e in fcs}, {first["id"], second["id"]})

    def test_create_drone_blank_specs_fallbacks_and_fc_target(self):
        first = self.client.post("/api/hangar/drones", json={"name": "TinyWhoop 65"}).json()
        self.assertEqual(first["electronic_count"], 2)
        by_kind = {e["kind"]: e for e in first["electronics"]}
        self.assertEqual(by_kind["fc"]["name"], "TinyWhoop 65 Flight Controller")
        self.assertEqual(by_kind["camera"]["name"], "TinyWhoop 65 Camera")
        self.assertNotIn("vtx", by_kind)

        second = self.client.post(
            "/api/hangar/drones",
            json={"name": "LR 7", "specs": {"fc_target": "MATEKF722SE"}},
        ).json()
        fc = next(e for e in second["electronics"] if e["kind"] == "fc")
        self.assertEqual(fc["name"], "MATEKF722SE")
        self.assertEqual(fc["spec"], "")

    def test_track_fc_problems_state_and_drone_linking(self):
        drone_a = self.client.post("/api/hangar/drones", json={"name": "Quad A"}).json()
        drone_b = self.client.post("/api/hangar/drones", json={"name": "Quad B"}).json()

        # Create a standalone spare FC
        spare_fc = self.client.post(
            "/api/hangar/electronics",
            json={
                "name": "SpeedyBee F405 V4",
                "kind": "fc",
                "state": "good",
                "serial": "FC-02",
                "spec": "SPEEDYBEEF405V4",
                "location": "Bench Drawer 1",
            },
        )
        self.assertEqual(spare_fc.status_code, 201, spare_fc.text)
        fc = spare_fc.json()
        self.assertIsNone(fc["drone_id"])
        self.assertEqual(fc["state"], "good")
        self.assertEqual(fc["open_issue_count"], 0)

        # Log a problem on the FC; default transitions good -> issue
        with_issue = self.client.post(
            f'/api/hangar/electronics/{fc["id"]}/issues',
            json={"summary": "Lifted TX3 pad during solder rework"},
        )
        self.assertEqual(with_issue.status_code, 201, with_issue.text)
        fc = with_issue.json()
        self.assertEqual(fc["state"], "issue")
        self.assertEqual(fc["open_issue_count"], 1)
        issue_id = fc["issues"][0]["id"]
        self.assertFalse(fc["issues"][0]["resolved"])

        # Link this FC to Quad A via PATCH
        linked = self.client.patch(
            f'/api/hangar/electronics/{fc["id"]}',
            json={"drone_id": drone_a["id"], "state": "faulty"},
        )
        self.assertEqual(linked.status_code, 200, linked.text)
        self.assertEqual(linked.json()["drone_id"], drone_a["id"])
        self.assertEqual(linked.json()["drone_name"], "Quad A")
        self.assertEqual(linked.json()["state"], "faulty")

        # Overview reports it under attention_items
        ov = self.client.get("/api/overview").json()
        self.assertGreaterEqual(ov["electronics"]["attention_count"], 1)
        self.assertIn(fc["id"], [e["id"] for e in ov["electronics"]["attention_items"]])

        # Quad A reports the electronic issue count
        drone_a_detail = self.client.get(f'/api/hangar/drones/{drone_a["id"]}').json()
        self.assertEqual(drone_a_detail["electronic_issue_count"], 1)

        # Resolve the issue and set back to working
        resolved = self.client.patch(
            f'/api/hangar/electronics/{fc["id"]}/issues/{issue_id}',
            json={"resolved": True, "state": "good"},
        )
        self.assertEqual(resolved.status_code, 200, resolved.text)
        self.assertEqual(resolved.json()["open_issue_count"], 0)
        self.assertTrue(resolved.json()["issues"][0]["resolved"])
        self.assertEqual(resolved.json()["state"], "good")

        # Move FC to Quad B using drone electronics sync endpoint
        synced = self.client.put(
            f'/api/hangar/drones/{drone_b["id"]}/electronics',
            json={"electronic_ids": [fc["id"]]},
        )
        self.assertEqual(synced.status_code, 200, synced.text)
        self.assertEqual(synced.json()["electronic_ids"], [fc["id"]])

        # Unlink via PATCH with drone_id: null -> becomes unassigned spare
        unlinked = self.client.patch(
            f'/api/hangar/electronics/{fc["id"]}',
            json={"drone_id": None},
        )
        self.assertEqual(unlinked.status_code, 200, unlinked.text)
        self.assertIsNone(unlinked.json()["drone_id"])

        # Delete problem entry
        deleted_issue = self.client.delete(f'/api/hangar/electronics/{fc["id"]}/issues/{issue_id}')
        self.assertEqual(deleted_issue.status_code, 200, deleted_issue.text)
        self.assertEqual(deleted_issue.json()["issues"], [])

    def test_deleting_drone_preserves_electronics_as_unassigned_spares(self):
        drone = self.client.post(
            "/api/hangar/drones",
            json={"name": "Crash Quad", "specs": {"fc": "Kakute H7", "camera": "Walksnail Pro"}},
        ).json()
        fc_id = next(e["id"] for e in drone["electronics"] if e["kind"] == "fc")

        self.assertEqual(self.client.delete(f'/api/hangar/drones/{drone["id"]}').status_code, 200)
        fc = self.client.get(f"/api/hangar/electronics/{fc_id}")
        self.assertEqual(fc.status_code, 200)
        self.assertIsNone(fc.json()["drone_id"])
        self.assertIsNone(fc.json()["drone_name"])

    def test_update_drone_does_not_recreate_unlinked_consumables_or_electronics(self):
        drone = self.client.post(
            "/api/hangar/drones",
            json={"name": "Bando 5", "specs": {"fc": "Mamba F722", "motors": "TMotor Pacer 2207", "camera": "Phoenix 2"}},
        ).json()
        self.client.put(f'/api/hangar/drones/{drone["id"]}/electronics', json={"electronic_ids": []})
        updated = self.client.put(
            f'/api/hangar/drones/{drone["id"]}',
            json={
                "name": "Bando 5",
                "specs": {"fc": "Mamba F722", "motors": "TMotor Pacer 2207", "camera": "Phoenix 2"},
                "consumable_ids": [],
            },
        )
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual(updated.json()["consumable_ids"], [])
        self.assertEqual(updated.json()["electronic_ids"], [])


if __name__ == "__main__":
    unittest.main()
