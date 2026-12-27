import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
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
        (self.directory / "scripts").mkdir()
        shutil.copy2(ROOT / "scripts/package-windows.ps1", self.directory / "scripts")
        shutil.copy2(ROOT / "scripts/build.command", self.directory / "scripts")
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
            "$source = Join-Path (Join-Path $PSScriptRoot '../..') 'asset'\n"
            "if (Test-Path -LiteralPath $source) { "
            "Copy-Item -Path (Join-Path $source '*') -Destination (Join-Path $package 'resources/app/asset') }\n"
            "if ($env:JTS_TEST_FAIL -ne 'incomplete') { "
            "New-Item -ItemType File -Path (Join-Path $package 'jtS3H.exe') | Out-Null }\n"
            "exit 0\n"
        )
        self.output = self.directory / "jtS3H-win32-x64"
        self.script = subprocess.check_output(
            ["wslpath", "-w", str(self.directory / "scripts/package-windows.ps1")], text=True,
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

    def test_running_output_is_preserved(self):
        system = subprocess.check_output(
            ["powershell.exe", "-NoProfile", "-Command", "[Console]::Write($env:SystemRoot)"], text=True,
        )
        shell = Path(subprocess.check_output(["wslpath", "-u", system], text=True).strip()) / "System32/cmd.exe"
        for name in ("jtS3H.exe", "win-unpacked/Scratch 3.exe"):
            with self.subTest(name):
                executable = self.output / name
                executable.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(shell, executable)
                executable.chmod(0o755)
                marker = self.output / "previous.txt"
                marker.write_text("previous")
                process = subprocess.Popen(
                    [str(executable), "/d", "/k", "echo ready"],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                )
                try:
                    # Wait until Windows has started the executable.
                    self.assertTrue(process.stdout.readline())
                    for arguments in (("-Overwrite",), ("-CheckRunning",)):
                        result = self.run_package(*arguments)
                        self.assertNotEqual(result.returncode, 0)
                        self.assertIn("running or in use", result.stderr)
                        self.assertTrue(executable.is_file())
                        self.assertEqual(marker.read_text(), "previous")
                        self.assertFalse(list(self.directory.glob(".jts3h-build-*")))
                finally:
                    # Stop only this copy; killing the WSL launcher can leave it running.
                    environment = self.environment.copy()
                    environment["JTS_TEST_EXE"] = subprocess.check_output(
                        ["wslpath", "-w", str(executable)], text=True,
                    ).strip()
                    environment["WSLENV"] += ":JTS_TEST_EXE"
                    subprocess.run(
                        ["powershell.exe", "-NoProfile", "-Command",
                         "Get-Process | Where-Object { $_.Path -eq $env:JTS_TEST_EXE } | Stop-Process -Force"],
                        env=environment, check=True, timeout=30,
                    )
                    process.wait(timeout=30)
                    process.stdin.close()
                    process.stdout.close()

                # Wait until Windows releases the stopped executable.
                for _ in range(20):
                    result = self.run_package("-CheckRunning")
                    if result.returncode == 0:
                        break
                    time.sleep(0.5)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertEqual(marker.read_text(), "previous")
                result = self.run_package("-Overwrite")
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertFalse(marker.exists())

    def test_build_command_runs_windows_packager_and_assembles_package(self):
        windows_node = subprocess.run(
            ["powershell.exe", "-NoProfile", "-Command",
             "$p = [Environment]::GetEnvironmentVariable('NVM_SYMLINK','User'); "
             "if (-not (Get-Command node.exe -ErrorAction SilentlyContinue) -and "
             "(-not $p -or -not (Test-Path -LiteralPath (Join-Path $p 'node.exe')))) { exit 1 }"],
            capture_output=True,
        )
        if windows_node.returncode:
            self.skipTest("Windows Node.js is unavailable")
        (self.directory / "asset").mkdir()
        for name in ("WiFiManager", "ffplay"):
            package = self.directory / "packages" / name
            package.mkdir(parents=True)
            executable = package / ("bin/ffplay.exe" if name == "ffplay" else f"{name}.exe")
            executable.parent.mkdir(exist_ok=True)
            executable.write_bytes(name.encode())
            (package / "LICENSE").write_text("license")
            (self.directory / "asset" / f"{name}.exe").write_bytes(name.encode())
        (self.directory / "packages/ffplay/README.txt").write_text("info")
        for program in ("jtbricktiles-uart", "jtbricktiles-gatt"):
            microbit = self.directory / "microbit" / program
            (microbit / "licenses").mkdir(parents=True)
            for name in (f"{program}-v1.hex", f"{program}-v2.hex", "README.md", "THIRD_PARTY_NOTICES.md",
                         "licenses/Apache-2.0.txt"):
                (microbit / name).write_text(name)
        desktop = self.directory / "desktop"
        desktop.mkdir()
        (desktop / "Scratch 3.exe").write_bytes(b"desktop")
        result = subprocess.run(
            ["bash", str(self.directory / "scripts/build.command"), "--overwrite", str(desktop)],
            env=self.environment, capture_output=True, text=True, errors="replace", timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.output / "resources/app/asset/ffplay.exe").read_bytes(), b"ffplay")
        self.assertEqual((self.output / "win-unpacked/Scratch 3.exe").read_bytes(), b"desktop")
        self.assertTrue((self.output / "microbit/jtbricktiles-uart/jtbricktiles-uart-v2.hex").is_file())
        self.assertTrue((self.output / "microbit/jtbricktiles-gatt/jtbricktiles-gatt-v2.hex").is_file())
        marker = self.output / "marker"
        marker.write_text("existing")
        environment = self.environment.copy()
        environment["JTS_TEST_FAIL"] = "yes"
        result = subprocess.run(
            ["bash", str(self.directory / "scripts/build.command"), "--overwrite", str(desktop)],
            env=environment, capture_output=True, text=True, errors="replace", timeout=60,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(marker.read_text(), "existing")


if __name__ == "__main__":
    unittest.main()
