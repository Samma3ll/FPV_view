import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fpv import nas


class NasMountTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="fpv-nas-test-")
        self.addCleanup(self.temp.cleanup)
        root_patch = patch.object(nas, "NAS_ROOT", Path(self.temp.name))
        root_patch.start()
        self.addCleanup(root_patch.stop)
        self.row = {
            "id": "test-share", "protocol": "nfs", "host": "192.168.10.10",
            "share_path": "/mnt/pool0/Media/Drone", "mount_opts": "",
            "read_only": 1, "nfs_version": "", "smb_version": "",
            "username": "", "password": "", "domain": "", "updated": 1,
        }
        self.addCleanup(nas._MOUNTED_VERSION.pop, self.row["id"], None)

    def test_nfs_server_error_is_preserved(self):
        result = subprocess.CompletedProcess([], 32, "", "mount.nfs: access denied by server while mounting")
        with patch.object(nas.subprocess, "run", return_value=result):
            with self.assertRaises(nas.NasUnavailable) as caught:
                nas._mount_unlocked(self.row)
        message = str(caught.exception)
        self.assertIn("Access denied by NFS server", message)
        self.assertIn("mount.nfs: access denied", message)
        self.assertNotIn("Mount utility is unavailable", message)
        self.assertNotIn(self.row["id"], nas._MOUNTED_VERSION)

    def test_smb_error_redacts_password_and_removes_credentials(self):
        self.row.update(protocol="smb", share_path="drone", username="pilot", password="secret-value")
        credentials = []

        def fail_mount(cmd, **kwargs):
            options = cmd[cmd.index("-o") + 1].split(",")
            path = Path(next(opt.split("=", 1)[1] for opt in options if opt.startswith("credentials=")))
            self.assertTrue(path.is_file())
            credentials.append(path)
            return subprocess.CompletedProcess(cmd, 32, "", "mount error(13): Permission denied secret-value")

        with patch.object(nas.subprocess, "run", side_effect=fail_mount):
            with self.assertRaises(nas.NasUnavailable) as caught:
                nas._mount_unlocked(self.row)
        self.assertIn("Authentication failed or access denied", str(caught.exception))
        self.assertNotIn(self.row["password"], str(caught.exception))
        self.assertFalse(credentials[0].exists())

    def test_missing_mount_executable_has_environment_hint(self):
        with patch.object(nas.subprocess, "run", side_effect=FileNotFoundError(2, "No such file", "mount")):
            with self.assertRaisesRegex(nas.NasUnavailable, "Mount utility is unavailable.*mount"):
                nas._mount_unlocked(self.row)

    def test_nfs_permission_hint_covers_server_and_container(self):
        result = subprocess.CompletedProcess([], 32, "", "mount.nfs: Operation not permitted")
        with patch.object(nas.subprocess, "run", return_value=result):
            with self.assertRaises(nas.NasUnavailable) as caught:
                nas._mount_unlocked(self.row)
        message = str(caught.exception)
        self.assertIn("SYS_ADMIN", message)
        self.assertIn("server's export/privileged-port policy", message)

    def test_smb_capability_hint_names_required_capabilities(self):
        self.row.update(protocol="smb", share_path="drone")
        result = subprocess.CompletedProcess([], 2, "", "Unable to apply new capability set.")
        with patch.object(nas.subprocess, "run", return_value=result):
            with self.assertRaises(nas.NasUnavailable) as caught:
                nas._mount_unlocked(self.row)
        self.assertIn("SYS_ADMIN and DAC_READ_SEARCH", str(caught.exception))

    def test_timeout_keeps_network_hint(self):
        with patch.object(nas.subprocess, "run", side_effect=subprocess.TimeoutExpired("mount", 20)):
            with self.assertRaisesRegex(nas.NasUnavailable, "Connection timed out"):
                nas._mount_unlocked(self.row)

    def test_success_records_mount_version(self):
        with patch.object(nas.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "", "")):
            point = nas._mount_unlocked(self.row)
        self.assertEqual(point, Path(self.temp.name) / self.row["id"])
        self.assertEqual(nas._MOUNTED_VERSION[self.row["id"]], 1)


if __name__ == "__main__":
    unittest.main()
