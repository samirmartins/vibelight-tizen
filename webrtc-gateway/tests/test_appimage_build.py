"""Check the AppImage runtime dependency contract."""
import os
import subprocess
import unittest
from pathlib import Path

GATEWAY = Path(__file__).resolve().parents[1]

class AppImageBuild(unittest.TestCase):
    def test_runtime_dependency_policy(self):
        verifier = GATEWAY / "packaging/linux/check-appdir.sh"
        self.assertTrue(verifier.is_file())
        if os.environ.get("VIBELIGHT_TEST_APPDIR"):
            checked = subprocess.run(["bash", str(verifier), os.environ["VIBELIGHT_TEST_APPDIR"]],
                                     capture_output=True, text=True)
            self.assertEqual(checked.returncode, 0, checked.stderr)
    def test_no_build_rpath(self):
        recipe = (GATEWAY / "packaging/linux/build-appimage.sh").read_text()
        self.assertIn("-DCMAKE_SKIP_RPATH=ON", recipe)
        self.assertIn("check-appdir.sh", recipe)


if __name__ == "__main__":
    unittest.main()
