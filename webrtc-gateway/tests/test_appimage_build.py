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
    def test_legal_notices(self):
        recipe = (GATEWAY / "packaging/linux/build-appimage.sh").read_text()
        self.assertIn("usr/share/doc/vibelight-gateway", recipe)
        appdir = os.environ.get("VIBELIGHT_TEST_APPDIR")
        if appdir:
            doc = Path(appdir) / "usr/share/doc/vibelight-gateway"
            for name, source in {
                "LICENSE": "LICENSE",
                "THIRD_PARTY_NOTICES.md": "THIRD_PARTY_NOTICES.md",
                "moonlight-common-c-LICENSE.txt": "third_party/moonlight-common-c/LICENSE.txt",
                "enet-LICENSE": "third_party/moonlight-common-c/enet/LICENSE",
                "nanors-LICENSE": "third_party/moonlight-common-c/nanors/LICENSE",
                "json-LICENSE.MIT": "third_party/json/LICENSE.MIT",
                "libdatachannel-LICENSE": "third_party/libdatachannel/LICENSE",
                "dav1d-repository-copyright.txt": "licenses/dav1d.txt",
                "WINDOWS-GATEWAY-LICENSES.txt": "licenses/windows-gateway.txt",
            }.items():
                self.assertEqual((doc / name).read_bytes(), (GATEWAY / source).read_bytes(), name)
            for name in ("libdav1d5-copyright", "libpugixml1v5-copyright",
                         "libjuice-LICENSE", "libsrtp-LICENSE", "plog-LICENSE", "usrsctp-LICENSE.md",
                         "BUILD-LICENSES.md"):
                self.assertGreater((doc / name).stat().st_size, 0, name)
    def test_no_build_rpath(self):
        recipe = (GATEWAY / "packaging/linux/build-appimage.sh").read_text()
        self.assertIn("-DCMAKE_SKIP_RPATH=ON", recipe)
        self.assertIn("check-appdir.sh", recipe)


if __name__ == "__main__":
    unittest.main()
