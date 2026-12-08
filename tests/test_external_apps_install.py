import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
import zipfile


ROOT = Path(__file__).resolve().parents[1]


class ExternalAppsInstallTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.repo = self.root / "s3h"
        (self.repo / "asset").mkdir(parents=True)
        (self.repo / "scripts").mkdir()
        shutil.copy2(ROOT / "scripts/install-external-apps.sh", self.repo / "scripts")
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        (self.repo / ".gitignore").write_text(
            "/packages/\n/asset/WiFiManager.exe\n/asset/ffplay.exe\n"
        )
        wifi = self.repo / "packages/WiFiManager"
        wifi.mkdir(parents=True)
        (wifi / "WiFiManager.exe").write_bytes(b"wifi")
        (wifi / "LICENSE").write_text("license")
        self.archive = self.root / "ffmpeg.zip"
        with zipfile.ZipFile(self.archive, "w") as archive:
            archive.writestr("ffmpeg-9.1-essentials_build/", "")
            archive.writestr("ffmpeg-9.1-essentials_build/bin/", "")
            archive.writestr("ffmpeg-9.1-essentials_build/bin/ffplay.exe", b"ffplay")
            archive.writestr("ffmpeg-9.1-essentials_build/bin/ffmpeg.exe", b"ffmpeg")
            archive.writestr("ffmpeg-9.1-essentials_build/LICENSE", "GPL")
            archive.writestr("ffmpeg-9.1-essentials_build/README.txt", "source information")
        (self.root / "sha256").write_text(hashlib.sha256(self.archive.read_bytes()).hexdigest())
        commands = self.root / "commands"
        commands.mkdir()
        self.mock(commands, "curl", '''
url="$6"
output="$8"
echo "$url" >> "$CALLS"
case "$url" in
    *.sha256) cp "$FIXTURES/sha256" "$output";;
    *.zip) cp "$FIXTURES/ffmpeg.zip" "$output";;
    *) exit 1;;
esac
''')
        self.mock(commands, "wslpath", 'printf "%s\\n" "$2"\n')
        self.mock(commands, "powershell.exe", 'exit 0\n')
        self.env = os.environ.copy()
        self.env.update(PATH=f"{commands}{os.pathsep}{self.env['PATH']}",
                        FIXTURES=str(self.root), CALLS=str(self.root / "calls"), ETROBO_OS="win")

    @staticmethod
    def mock(directory, name, body):
        path = directory / name
        path.write_text("#!/usr/bin/env bash\n" + body)
        path.chmod(0o755)

    def install(self):
        return subprocess.run(["bash", str(self.repo / "scripts/install-external-apps.sh")],
                              env=self.env, capture_output=True, text=True)

    def test_missing_external_package_tools_are_installed(self):
        command = (
            'command() { if [ "$2" == "jq" ] && [ -z "$installed" ]; then return 1; fi; '
            'builtin command "$@"; }; '
            'sudo() { echo "$*" > "$CALLS"; installed=yes; }; '
            'source <(sed -n \'/^# Install missing archive/,/^# Reject unsafe destinations/{'
            '/^# Reject unsafe destinations/!p;}\' "$INSTALL_SCRIPT")'
        )
        self.env["INSTALL_SCRIPT"] = str(ROOT / "scripts/install-external-apps.sh")
        result = subprocess.run(["bash", "-c", command], env=self.env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "calls").read_text().strip(), "-A apt install -y jq")

    def test_rejects_non_windows_without_downloading(self):
        self.env["ETROBO_OS"] = "linux"
        result = self.install()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("require Windows", result.stderr)
        self.assertFalse((self.root / "calls").exists())
        self.assertFalse((self.repo / "packages/ffplay").exists())

    def test_installs_and_reuses_packages(self):
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.repo / "asset/ffplay.exe").read_bytes(), b"ffplay")
        self.assertTrue((self.repo / "packages/ffplay/LICENSE").is_file())
        self.assertEqual({package.name for package in (self.repo / "packages").iterdir()},
                         {"WiFiManager", "ffplay"})
        self.assertEqual((self.repo / "packages/ffplay/bin/ffmpeg.exe").read_bytes(), b"ffmpeg")
        (self.root / "calls").unlink()
        (self.repo / "asset/ffplay.exe").write_bytes(b"old")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.repo / "asset/ffplay.exe").read_bytes(), b"ffplay")
        self.assertFalse((self.root / "calls").exists())

    def test_rejects_bad_checksum(self):
        (self.root / "sha256").write_text("0" * 64)
        result = self.install()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SHA-256", result.stderr)
        self.assertFalse((self.repo / "packages/ffplay").exists())

    def test_rejects_unsafe_ffmpeg_entries(self):
        original = self.archive.read_bytes()
        for entry in ("ffmpeg-9.1-essentials_build/../outside", "other/file"):
            with self.subTest(entry=entry):
                self.archive.write_bytes(original)
                with zipfile.ZipFile(self.archive, "a") as archive:
                    archive.writestr(entry, "unexpected")
                (self.root / "sha256").write_text(hashlib.sha256(self.archive.read_bytes()).hexdigest())
                result = self.install()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Unsafe or duplicate FFmpeg ZIP entry", result.stderr)
                self.assertFalse((self.repo / "packages/ffplay").exists())
                self.assertFalse((self.repo / "packages/outside").exists())


if __name__ == "__main__":
    unittest.main()
