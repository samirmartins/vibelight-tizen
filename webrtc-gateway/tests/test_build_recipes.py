"""Offline packaging contract checks, independent of cross compiler availability."""
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

GATEWAY = Path(__file__).resolve().parents[1]


class WindowsBuild(unittest.TestCase):
    def test_offline_build_entrypoints(self):
        windows = GATEWAY / "tools/windows"
        for name in ("CMakeLists.txt", "Dependencies.cmake", "verify_sources.py",
                     "sources.lock.json", "build-tools.lock.json", "build_inside.sh", "mingw-x64.cmake", "toolchain.lock"):
            self.assertTrue((windows / name).is_file(), name)
        self.assertEqual(len(json.loads((windows / "sources.lock.json").read_text())["components"]), 8)
        self.assertEqual(len(json.loads((windows / "build-tools.lock.json").read_text())), 3)

    def test_vendored_graph_matches_reviewed_checkout(self):
        verifier = GATEWAY / "tools/windows/verify_sources.py"
        checked = subprocess.run(["python3", str(verifier), "--vendored-only"], capture_output=True, text=True)
        self.assertEqual(checked.returncode, 0, checked.stderr)

    def test_acquisition_rejects_checkout_destination(self):
        # No source downloads or generated dependency sources belong in Git.
        helper = GATEWAY / "tools/windows/acquire_sources.py"
        checked = subprocess.run(["python3", "-B", str(helper), str(GATEWAY)], capture_output=True, text=True)
        self.assertNotEqual(checked.returncode, 0)
        self.assertIn("outside the checkout", checked.stderr)

    def test_rejects_corrupt_dependency_root(self):
        with tempfile.TemporaryDirectory() as root:
            verifier = GATEWAY / "tools/windows/verify_sources.py"
            self.assertTrue(verifier.is_file())
            checked = subprocess.run(["python3", str(verifier), "--sources", root], capture_output=True, text=True)
            self.assertNotEqual(checked.returncode, 0)
            self.assertIn("Source directory is missing", checked.stderr)

if __name__ == "__main__":
    unittest.main()
