#!/usr/bin/env bash
set -euo pipefail

# Accept an explicit Desktop output and opt in to replacing an existing package.
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
repo_dir="$(cd -- "$script_dir/.." && pwd -P)"
unset overwrite
if [ "${1:-}" == "--overwrite" ]; then
    overwrite="overwrite"
    shift
fi
if [ "$#" -gt 1 ] || { [ "$#" -gt 0 ] && [[ "$1" == --* ]]; }; then
    echo "Error: Usage: bash scripts/build.command [--overwrite] [desktop-output-directory]" >&2
    exit 1
fi
desktop_dir="${1:-$repo_dir/../scratch-desktop/dist/win-unpacked}"
output_dir="$repo_dir/jtS3H-win32-x64"
microbit_dir="$repo_dir/microbit"
packager="$script_dir/package-windows.ps1"

# Compare files by SHA-256; cmp is very slow on Windows drives under WSL.
same_file() {
    local first second
    first="$(sha256sum < "$1")" || return 1
    second="$(sha256sum < "$2")" || return 1
    [ "$first" == "$second" ]
}

# Check prerequisites and the external applications before replacing output.
if [ ! -f "$desktop_dir/Scratch 3.exe" ]; then
    echo "Error: Windows Scratch Desktop build not found: $desktop_dir" >&2
    echo "Run jtBrickTiles build dist or provide an existing Desktop output directory." >&2
    exit 1
fi
if [ ! -f "$packager" ] || [ ! -f "$repo_dir/node_modules/.bin/electron-builder.cmd" ]; then
    echo "Error: Windows electron-builder or its packaging script is missing." >&2
    echo "Install the s3h dependencies with Windows npm first." >&2
    exit 1
fi
if [ -L "$output_dir" ] || { [ -e "$output_dir" ] && [ ! -d "$output_dir" ]; }; then
    echo "Error: Refusing to overwrite a link or non-directory: $output_dir" >&2
    exit 1
fi
if [ -e "$output_dir" ] && [ -z "${overwrite:-}" ]; then
    echo "Error: Output already exists and will not be overwritten: $output_dir" >&2
    exit 1
fi
for name in WiFiManager ffplay; do
    executable="$repo_dir/packages/$name/$name.exe"
    if [ "$name" == "ffplay" ]; then executable="$repo_dir/packages/ffplay/bin/ffplay.exe"; fi
    if [ ! -s "$repo_dir/packages/$name/LICENSE" ] || [ ! -s "$executable" ] ||
       ! same_file "$executable" "$repo_dir/asset/$name.exe"; then
        echo "Error: $name package, license, or matching asset is missing. Prepare external applications first." >&2
        exit 1
    fi
done
if [ ! -s "$repo_dir/packages/ffplay/README.txt" ]; then
    echo "Error: ffplay README is missing. Prepare external applications first." >&2
    exit 1
fi
# The micro:bit (UART) and micro:bit (GATT) programs are shipped as hex files built with MakeCode,
# with their notices. The check program (jtbricktiles-gatt-check) is for development and is not shipped.
for program in jtbricktiles-uart jtbricktiles-gatt; do
    for name in "$program-v1.hex" "$program-v2.hex" README.md THIRD_PARTY_NOTICES.md licenses/Apache-2.0.txt; do
        if [ ! -s "$microbit_dir/$program/$name" ]; then
            echo "Error: micro:bit program file is missing: microbit/$program/$name" >&2
            exit 1
        fi
    done
done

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
repository_windows="$(windows_path "$repo_dir")"
if [[ ! "$repository_windows" =~ ^[A-Za-z]:\\ ]]; then
    echo "Error: Windows packaging requires an s3h repository on a Windows drive: $repo_dir" >&2
    exit 1
fi
export S3H_PACKAGER="$(windows_path "$packager")"
export S3H_PACKAGER_OVERWRITE="${overwrite:-no-overwrite}"
export WSLENV="${WSLENV:+$WSLENV:}S3H_PACKAGER:S3H_PACKAGER_OVERWRITE"

echo "Packaging jtS3H for Windows x64..."
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command '
    $ErrorActionPreference = "Stop"
    $paths = @(
        [Environment]::GetEnvironmentVariable("Path", "Machine"),
        [Environment]::GetEnvironmentVariable("Path", "User"),
        $(if ([Environment]::GetEnvironmentVariable("NVM_HOME", "User")) {
            [Environment]::GetEnvironmentVariable("NVM_HOME", "User")
        } else { [Environment]::GetEnvironmentVariable("NVM_HOME", "Machine") }),
        $(if ([Environment]::GetEnvironmentVariable("NVM_SYMLINK", "User")) {
            [Environment]::GetEnvironmentVariable("NVM_SYMLINK", "User")
        } else { [Environment]::GetEnvironmentVariable("NVM_SYMLINK", "Machine") }),
        $env:Path
    )
    $env:Path = ($paths | Where-Object { $_ }) -join ";"
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
        [Console]::Error.WriteLine("Error: Windows Node.js is not available in PATH.")
        exit 1
    }
    if ($env:S3H_PACKAGER_OVERWRITE -eq "overwrite") { & $env:S3H_PACKAGER -Overwrite }
    else { & $env:S3H_PACKAGER }
    if (-not $?) { exit 1 }
'

# Check the assets that electron-builder packaged.
if [ ! -f "$output_dir/jtS3H.exe" ] || [ ! -d "$output_dir/resources/app/asset" ]; then
    echo "Error: electron-builder did not produce the expected jtS3H files." >&2
    exit 1
fi
for name in WiFiManager ffplay; do
    if ! same_file "$repo_dir/asset/$name.exe" "$output_dir/resources/app/asset/$name.exe"; then
        echo "Error: Packaged asset does not match: $name.exe" >&2
        exit 1
    fi
done
if [ -e "$output_dir/packages" ] || [ -L "$output_dir/packages" ]; then
    echo "Error: Unexpected packages directory in build output: $output_dir/packages" >&2
    exit 1
fi
# The app uses resources/app/asset; packages only keeps the licenses and documents of those executables.
for name in WiFiManager ffplay; do
    if ! mkdir -p -- "$output_dir/packages/$name" ||
       ! find "$repo_dir/packages/$name" -maxdepth 1 -type f ! -iname '*.exe' \
           -exec cp -t "$output_dir/packages/$name" -- {} +; then
        echo "Error: Could not copy the $name license and documents to $output_dir." >&2
        exit 1
    fi
done
# Put the micro:bit programs, their hex files and notices where users can find them.
if [ -e "$output_dir/microbit" ] || [ -L "$output_dir/microbit" ]; then
    echo "Error: Unexpected microbit directory in build output: $output_dir/microbit" >&2
    exit 1
fi
if ! mkdir -p -- "$output_dir/microbit"; then
    echo "Error: Could not create $output_dir/microbit." >&2
    exit 1
fi
for program in jtbricktiles-uart jtbricktiles-gatt; do
    if ! cp -R -- "$microbit_dir/$program" "$output_dir/microbit/"; then
        echo "Error: Could not copy the micro:bit program $program to $output_dir." >&2
        exit 1
    fi
done
if ! cp -R -- "$desktop_dir" "$output_dir/win-unpacked"; then
    echo "Error: Could not assemble jtS3H in $output_dir." >&2
    exit 1
fi
echo "Windows package created: $output_dir"
