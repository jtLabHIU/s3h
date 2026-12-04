import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(
    shutil.which("powershell.exe") and shutil.which("wslpath"),
    "Windows PowerShell and wslpath are required",
)
class PackageWindowsTests(unittest.TestCase):
    def setUp(self):
        windows_temp = subprocess.check_output(
            ["powershell.exe", "-NoProfile", "-Command", "[Console]::Write($env:TEMP)"],
            text=True,
        )
        temporary_parent = subprocess.check_output(
            ["wslpath", "-u", windows_temp], text=True,
        ).strip()
        self.temporary = tempfile.TemporaryDirectory(
            prefix="jts3h package test ", dir=temporary_parent,
        )
        self.addCleanup(self.temporary.cleanup)
        self.directory = Path(self.temporary.name)
        shutil.copy2(ROOT / "package-windows.ps1", self.directory)
        binary = self.directory / "node_modules/.bin"
        binary.mkdir(parents=True)
        (binary / "electron-builder.cmd").write_text(
            '@powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0fake-builder.ps1" %*\r\n'
            '@exit /b %ERRORLEVEL%\r\n'
        )
        (binary / "fake-builder.ps1").write_text(
            "if ($env:JTS_TEST_FAIL -eq 'yes') { exit 7 }\n"
            "$option = $args | Where-Object { $_ -like '--config.directories.output=*' }\n"
            "if (-not $option) { exit 2 }\n"
            "$output = $option.Substring('--config.directories.output='.Length)\n"
            "$package = Join-Path $output 'win-unpacked'\n"
            "New-Item -ItemType Directory -Force -Path (Join-Path $package 'resources/app/asset') | Out-Null\n"
            "if ($env:JTS_TEST_FAIL -ne 'incomplete') { "
            "New-Item -ItemType File -Path (Join-Path $package 'jtS3H.exe') | Out-Null }\n"
            "exit 0\n"
        )
        self.output = self.directory / "jtS3H-win32-x64"
        self.script = subprocess.check_output(
            ["wslpath", "-w", str(self.directory / "package-windows.ps1")], text=True,
        ).strip()
        self.environment = os.environ.copy()
        self.environment["WSLENV"] = ":".join(filter(None, [
            self.environment.get("WSLENV"), "JTS_TEST_FAIL",
        ]))

    def run_package(self, *args, failure="no"):
        environment = self.environment.copy()
        environment["JTS_TEST_FAIL"] = failure
        return subprocess.run(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass",
             "-File", self.script, *args],
            env=environment, capture_output=True, text=True, errors="replace", timeout=30,
        )

    def test_new_output_is_created_without_overwrite(self):
        result = self.run_package()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue((self.output / "jtS3H.exe").is_file())
        self.assertFalse(list(self.directory.glob(".jts3h-build-*")))

    def test_existing_output_requires_overwrite_and_failed_build_preserves_it(self):
        self.output.mkdir()
        marker = self.output / "previous.txt"
        marker.write_text("previous")
        result = self.run_package()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("will not be overwritten", result.stderr)
        self.assertEqual(marker.read_text(), "previous")

        result = self.run_package("-Overwrite", failure="yes")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("exit code 7", result.stderr)
        self.assertEqual(marker.read_text(), "previous")
        self.assertFalse(list(self.directory.glob(".jts3h-build-*")))

        result = self.run_package("-Overwrite", failure="incomplete")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("did not produce the expected", result.stderr)
        self.assertEqual(marker.read_text(), "previous")
        self.assertFalse(list(self.directory.glob(".jts3h-build-*")))

        result = self.run_package("-Overwrite")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(marker.exists())
        self.assertTrue((self.output / "jtS3H.exe").is_file())
        self.assertTrue((self.output / "resources/app/asset").is_dir())
        self.assertFalse(list(self.directory.glob(".jts3h-build-*")))


if __name__ == "__main__":
    unittest.main()
