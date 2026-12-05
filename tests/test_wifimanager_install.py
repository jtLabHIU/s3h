import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
import zipfile


ROOT = Path(__file__).resolve().parents[1]


class WiFiManagerInstallTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.repo = self.root / "s3h"
        (self.repo / "asset").mkdir(parents=True)
        (self.repo / "scripts").mkdir()
        shutil.copy2(ROOT / "scripts/install-external-apps.sh", self.repo / "scripts")
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        (self.repo / ".gitignore").write_text(
            "/packages/\n/asset/WiFiManager*\n/asset/ffplay.exe\n/asset/zadig.exe\n"
        )
        for name in ("ffplay", "zadig"):
            package = self.repo / "packages" / name
            package.mkdir(parents=True)
            executable = package / ("bin/ffplay.exe" if name == "ffplay" else "zadig.exe")
            executable.parent.mkdir(exist_ok=True)
            executable.write_bytes(b"existing")
            (package / "LICENSE").write_text("license")
            (package / ("README.txt" if name == "ffplay" else "LICENSE-LGPL")).write_text("notice")
        commands = self.root / "commands"
        commands.mkdir()
        curl = commands / "curl"
        curl.write_text(
            '#!/usr/bin/env bash\n'
            'echo "$6" >> "$CALLS"\n'
            'if [[ "$6" == */releases/latest ]]; then cp "$RELEASE" "$8"; '
            'else cp "$ARCHIVE" "$8"; fi\n'
        )
        curl.chmod(0o755)
        for name in ("powershell.exe", "wslpath"):
            command = commands / name
            command.write_text("#!/usr/bin/env bash\nexit 0\n")
            command.chmod(0o755)
        self.archive = self.root / "release.zip"
        self.release = self.root / "release.json"
        self.calls = self.root / "calls"
        self.environment = os.environ.copy()
        self.environment.update(
            PATH=f"{commands}{os.pathsep}{self.environment['PATH']}",
            CALLS=str(self.calls), ARCHIVE=str(self.archive), RELEASE=str(self.release), ETROBO_OS="win",
        )

    def prepare_release(self, extra_entries=(), *, license=True, bad_digest=False):
        with zipfile.ZipFile(self.archive, "w") as archive:
            archive.writestr("WiFiManager.exe", b"test executable")
            if license:
                archive.writestr("LICENSE", "MIT license and copyright notice")
            archive.writestr("VERSION.txt", "v1.0.4")
            for name, contents in extra_entries:
                archive.writestr(name, contents)
        digest = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        if bad_digest:
            digest = "0" * 64
        name = "WiFiManager-1.0.4-win-x64.zip"
        self.release.write_text(json.dumps({
            "tag_name": "v1.0.4",
            "assets": [{
                "name": name, "state": "uploaded", "digest": f"sha256:{digest}",
                "browser_download_url": (
                    "https://github.com/calanchenlins/WiFiManager/releases/download/v1.0.4/" + name
                ),
            }],
        }))

    def run_installer(self):
        return subprocess.run(
            ["bash", str(self.repo / "scripts/install-external-apps.sh")],
            env=self.environment, capture_output=True, text=True,
        )

    def test_installs_license_and_reuses_package_without_network(self):
        self.prepare_release()
        result = self.run_installer()
        self.assertEqual(result.returncode, 0, result.stderr)
        package = self.repo / "packages/WiFiManager"
        asset = self.repo / "asset/WiFiManager.exe"
        self.assertEqual(asset.read_bytes(), b"test executable")
        self.assertEqual((package / "LICENSE").read_text(), "MIT license and copyright notice")
        self.assertEqual(json.loads((package / ".jtscratch-release.json").read_text())["tag"], "v1.0.4")
        self.assertEqual(len(self.calls.read_text().splitlines()), 2)

        asset.write_bytes(b"old executable")
        self.calls.unlink()
        result = self.run_installer()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(asset.read_bytes(), b"test executable")
        self.assertFalse(self.calls.exists())

    def test_rejects_bad_checksum_missing_license_and_unsafe_zip(self):
        for scenario in ("checksum", "license", "traversal", "symlink"):
            with self.subTest(scenario=scenario):
                symlink = zipfile.ZipInfo("link")
                symlink.create_system = 3
                symlink.external_attr = (0o120777 << 16)
                entries = {
                    "traversal": [("../outside", "bad")],
                    "symlink": [(symlink, "target")],
                }.get(scenario, [])
                self.prepare_release(entries, license=scenario != "license",
                                     bad_digest=scenario == "checksum")
                asset = self.repo / "asset/WiFiManager.exe"
                asset.write_bytes(b"existing")
                result = self.run_installer()
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn("Error:", result.stderr)
                self.assertEqual(asset.read_bytes(), b"existing")
                self.assertFalse((self.repo / "packages/WiFiManager").exists())
                self.assertFalse((self.repo / "outside").exists())

    def test_incomplete_existing_package_is_not_replaced(self):
        package = self.repo / "packages/WiFiManager"
        package.mkdir(parents=True)
        (package / "WiFiManager.exe").write_bytes(b"existing")
        result = self.run_installer()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Incomplete WiFiManager package", result.stderr)
        self.assertEqual((package / "WiFiManager.exe").read_bytes(), b"existing")
        self.assertFalse(self.calls.exists())

    def test_missing_gitignore_rules_prevent_download(self):
        (self.repo / ".gitignore").write_text("")
        result = self.run_installer()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("update the s3h .gitignore", result.stderr)
        self.assertFalse((self.repo / "packages/WiFiManager").exists())
        self.assertFalse(self.calls.exists())


if __name__ == "__main__":
    unittest.main()
