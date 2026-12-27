import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


class BuildCommandTests(unittest.TestCase):
    PROGRAMS = ("jtbricktiles-uart", "jtbricktiles-gatt")

    @staticmethod
    def program_files(program):
        return (f"{program}-v1.hex", f"{program}-v2.hex", "README.md", "THIRD_PARTY_NOTICES.md",
                "licenses/Apache-2.0.txt", "main.ts")

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="s3h build ")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.repo = self.root / "s3h"
        self.repo.mkdir()
        (self.repo / "scripts").mkdir()
        shutil.copy2(ROOT / "scripts/build.command", self.repo / "scripts")
        (self.repo / "scripts/package-windows.ps1").touch()
        shutil.copy2(ROOT / "package.json", self.repo)
        (self.repo / "node_modules/.bin").mkdir(parents=True)
        (self.repo / "node_modules/.bin/electron-builder.cmd").touch()
        (self.repo / "asset").mkdir()
        for name in ("WiFiManager", "ffplay"):
            package = self.repo / "packages" / name
            package.mkdir(parents=True)
            executable = package / ("bin/ffplay.exe" if name == "ffplay" else f"{name}.exe")
            executable.parent.mkdir(exist_ok=True)
            executable.write_bytes(name.encode())
            (package / "LICENSE").write_text("license")
            (self.repo / "asset" / f"{name}.exe").write_bytes(name.encode())
        (self.repo / "packages/ffplay/README.txt").write_text("info")
        self.microbit = self.repo / "microbit"
        for program in self.PROGRAMS:
            (self.microbit / program / "licenses").mkdir(parents=True)
            for name in self.program_files(program):
                (self.microbit / program / name).write_text(name)
        # The check program stays in the repository.
        (self.microbit / "jtbricktiles-gatt-check").mkdir()
        (self.microbit / "jtbricktiles-gatt-check/main.ts").write_text("check")
        self.desktop = self.root / "desktop output"
        self.desktop.mkdir()
        (self.desktop / "Scratch 3.exe").write_bytes(b"desktop")
        self.output = self.repo / "jtS3H-win32-x64"
        commands = self.root / "commands"
        commands.mkdir()
        self.mock(commands, "wslpath", 'printf "C:\\\\mock\\\\path\\n"\n')
        self.mock(commands, "powershell.exe", '''
if [ "$FAIL_PACKAGE" == "yes" ]; then exit 7; fi
if [ -e "$REPO/jtS3H-win32-x64" ]; then
    if [ "$S3H_PACKAGER_OVERWRITE" != "overwrite" ]; then exit 8; fi
    find "$REPO/jtS3H-win32-x64" -depth -delete || exit 1
fi
mkdir -p "$REPO/jtS3H-win32-x64/resources/app/asset"
cp "$REPO"/asset/*.exe "$REPO/jtS3H-win32-x64/resources/app/asset/"
touch "$REPO/jtS3H-win32-x64/jtS3H.exe"
if [ "$MISSING_PACKAGED_ASSET" == "yes" ]; then
    rm "$REPO/jtS3H-win32-x64/resources/app/asset/ffplay.exe"
fi
''')
        self.environment = os.environ.copy()
        self.environment.update(PATH=f"{commands}{os.pathsep}{self.environment['PATH']}",
                                REPO=str(self.repo), FAIL_PACKAGE="", MISSING_PACKAGED_ASSET="")

    @staticmethod
    def mock(directory, name, body):
        path = directory / name
        path.write_text("#!/usr/bin/env bash\n" + body)
        path.chmod(0o755)

    def build(self, *args):
        return subprocess.run(["bash", str(self.repo / "scripts/build.command"), *args, str(self.desktop)],
                              env=self.environment, capture_output=True, text=True)

    @unittest.skipUnless(shutil.which("npm"), "npm is required")
    def test_npm_dist_uses_default_sibling_desktop(self):
        desktop = self.root / "scratch-desktop/dist/win-unpacked"
        desktop.mkdir(parents=True)
        (desktop / "Scratch 3.exe").write_bytes(b"sibling desktop")
        result = subprocess.run(
            ["npm", "run", "dist"], cwd=self.repo, env=self.environment, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.output / "win-unpacked/Scratch 3.exe").read_bytes(), b"sibling desktop")

    def test_build_assembles_assets_packages_and_desktop_and_requires_overwrite(self):
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.output / "win-unpacked/Scratch 3.exe").read_bytes(), b"desktop")
        for name in ("WiFiManager", "ffplay"):
            self.assertEqual((self.output / f"resources/app/asset/{name}.exe").read_bytes(), name.encode())
            self.assertTrue((self.output / f"packages/{name}/LICENSE").is_file())
        # Executables are not duplicated; only their licenses and documents are kept.
        self.assertTrue((self.output / "packages/ffplay/README.txt").is_file())
        self.assertFalse(list((self.output / "packages").rglob("*.exe")))
        self.assertFalse((self.output / "asset").exists())
        # The micro:bit programs come with their hex files, notices and sources; the check program does not.
        for program in self.PROGRAMS:
            for name in self.program_files(program):
                self.assertEqual((self.output / "microbit" / program / name).read_text(), name)
        self.assertEqual(sorted(path.name for path in (self.output / "microbit").iterdir()), sorted(self.PROGRAMS))
        marker = self.output / "marker"
        marker.write_text("existing")
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(marker.read_text(), "existing")
        result = self.build("--overwrite")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(marker.exists())

    def test_rejects_missing_microbit_hex_before_packaging(self):
        for program in self.PROGRAMS:
            with self.subTest(program=program):
                hex_file = self.microbit / program / f"{program}-v2.hex"
                hex_file.unlink()
                result = self.build()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"microbit/{program}/{program}-v2.hex", result.stderr)
                self.assertFalse(self.output.exists())
                hex_file.write_text("hex")

    def test_rejects_mismatched_asset_before_packaging(self):
        (self.repo / "asset/ffplay.exe").write_bytes(b"wrong")
        result = self.build("--overwrite")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ffplay package, license, or matching asset", result.stderr)
        self.assertFalse(self.output.exists())

    def test_rejects_missing_packaged_asset(self):
        self.environment["MISSING_PACKAGED_ASSET"] = "yes"
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Packaged asset does not match: ffplay.exe", result.stderr)

    def test_packager_failure_preserves_existing_output(self):
        self.output.mkdir()
        marker = self.output / "marker"
        marker.write_text("existing")
        self.environment["FAIL_PACKAGE"] = "yes"
        result = self.build("--overwrite")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(marker.read_text(), "existing")


if __name__ == "__main__":
    unittest.main()
