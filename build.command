#!/usr/bin/env bash
set -euo pipefail

# Use an existing Windows Desktop build without changing its repository.
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
desktop_dir="$script_dir/../scratch-desktop/dist/win-unpacked"
output_dir="$script_dir/jtS3H-win32-x64"
packager="$script_dir/package-windows.ps1"

if [ ! -f "$desktop_dir/Scratch 3.exe" ]; then
    echo "Error: Windows Scratch Desktop build not found: $desktop_dir" >&2
    echo "Run jtScratch build before packaging jtS3H." >&2
    exit 1
fi
if [ ! -f "$packager" ] || [ ! -f "$script_dir/node_modules/.bin/electron-builder.cmd" ]; then
    echo "Error: Windows electron-builder or its packaging script is missing." >&2
    echo "Install the s3h dependencies with Windows npm first." >&2
    exit 1
fi
if [ -e "$output_dir" ] || [ -L "$output_dir" ]; then
    echo "Error: Output already exists and will not be overwritten: $output_dir" >&2
    exit 1
fi

# Run the installed packager with Windows Node.js from WSL or Git Bash.
if command -v wslpath >/dev/null 2>&1; then
    windows_path() { wslpath -w "$1"; }
elif command -v cygpath >/dev/null 2>&1; then
    windows_path() { cygpath -w "$1"; }
else
    echo "Error: WSL or Git Bash is required to convert paths for Windows." >&2
    exit 1
fi
if ! command -v powershell.exe >/dev/null 2>&1; then
    echo "Error: Windows PowerShell is required to run electron-builder." >&2
    exit 1
fi
export S3H_PACKAGER="$(windows_path "$packager")"
export WSLENV="${WSLENV:+$WSLENV:}S3H_PACKAGER"

echo "Packaging jtS3H for Windows x64..."
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command '
    $ErrorActionPreference = "Stop"
    $paths = @(
        [Environment]::GetEnvironmentVariable("Path", "Machine"),
        [Environment]::GetEnvironmentVariable("Path", "User"),
        [Environment]::GetEnvironmentVariable("NVM_HOME", "User"),
        [Environment]::GetEnvironmentVariable("NVM_SYMLINK", "User"),
        $env:Path
    )
    $env:Path = ($paths | Where-Object { $_ }) -join ";"
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
        [Console]::Error.WriteLine("Error: Windows Node.js is not available in PATH.")
        exit 1
    }
    & $env:S3H_PACKAGER
    if (-not $?) { exit 1 }
'

# Assemble the runtime layout expected by startup.js.
if [ ! -f "$output_dir/jtS3H.exe" ] || [ ! -d "$output_dir/resources/app/asset" ]; then
    echo "Error: electron-builder did not produce the expected jtS3H files." >&2
    exit 1
fi
cp -R "$output_dir/resources/app/asset" "$output_dir/asset"
cp -R "$desktop_dir" "$output_dir/win-unpacked"
echo "Windows package created: $output_dir"
