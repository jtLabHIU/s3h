#!/usr/bin/env bash
# Install the Windows external applications for s3h.
set -o pipefail

script_dir="$(cd -- "$(dirname -- "$0")" && pwd -P)"
repo_dir="$(cd -- "$script_dir/.." && pwd -P)"
packages_dir="$repo_dir/packages"
asset_dir="$repo_dir/asset"
unset temp_dir temp_asset

# Clean up only files created during this invocation.
cleanup() {
    local status="$?"
    if [ -n "$temp_asset" ] && [ -e "$temp_asset" ] && ! rm -f -- "$temp_asset"; then
        echo "Error: Could not remove temporary asset: $temp_asset" >&2
        status=1
    fi
    if [ -n "$temp_dir" ] && [ -d "$temp_dir" ] && ! find "$temp_dir" -depth -delete; then
        echo "Error: Could not remove temporary directory: $temp_dir" >&2
        status=1
    fi
    exit "$status"
}
trap cleanup EXIT

# External applications are supported only in a Windows shell or WSL.
if { [ -n "${ETROBO_OS:-}" ] && [ "$ETROBO_OS" != "win" ]; } ||
   ! command -v powershell.exe >/dev/null 2>&1 ||
   { ! command -v wslpath >/dev/null 2>&1 && ! command -v cygpath >/dev/null 2>&1; }; then
    echo "Error: External applications require Windows with WSL or Git Bash." >&2
    exit 1
fi

# Install missing archive and verification tools on systems with APT.
missing_tools=()
if [ "$(command -v jq)" == "" ]; then missing_tools+=(jq); fi
if [ "$(command -v unzip)" == "" ]; then missing_tools+=(unzip); fi
if [ "$(command -v sha256sum)" == "" ]; then missing_tools+=(coreutils); fi
if [ "${#missing_tools[@]}" -gt 0 ]; then
    if [ "$(command -v apt)" == "" ] || [ "$(command -v sudo)" == "" ]; then
        echo "Error: Install the required external package tools: ${missing_tools[*]}." >&2
        exit 1
    fi
    echo "Installing tools needed to prepare external packages: ${missing_tools[*]} ..."
    if ! sudo -A apt install -y "${missing_tools[@]}"; then
        echo "Error: Could not install external package tools: ${missing_tools[*]}." >&2
        exit 1
    fi
fi
for tool in jq unzip sha256sum curl git; do
    if [ "$(command -v "$tool")" == "" ]; then
        echo "Error: Required external package tool is not available: $tool." >&2
        exit 1
    fi
done

# Reject unsafe destinations and require Git to ignore generated files.
if [ -L "$packages_dir" ] || { [ -e "$packages_dir" ] && [ ! -d "$packages_dir" ]; } ||
   [ -L "$asset_dir" ] || [ ! -d "$asset_dir" ]; then
    echo "Error: Invalid external package or asset directory in $repo_dir." >&2
    exit 1
fi
for path in packages/WiFiManager/WiFiManager.exe packages/WiFiManager/LICENSE \
    packages/ffplay/bin/ffplay.exe packages/zadig/zadig.exe \
    asset/WiFiManager.exe asset/ffplay.exe asset/zadig.exe; do
    if ! git -C "$repo_dir" check-ignore -q -- "$path"; then
        echo "Error: $path is not ignored by Git; update the s3h .gitignore and remove tracked generated assets before retrying." >&2
        exit 1
    fi
done
if ! mkdir -p -- "$packages_dir"; then
    echo "Error: Could not create $packages_dir." >&2
    exit 1
fi
for name in WiFiManager ffplay zadig; do
    if [ -L "$packages_dir/$name" ] || [ -L "$asset_dir/$name.exe" ] ||
       { [ -e "$asset_dir/$name.exe" ] && [ ! -f "$asset_dir/$name.exe" ]; }; then
        echo "Error: Invalid $name package or asset location." >&2
        exit 1
    fi
done

# Reject incomplete retained packages before downloading anything.
validate_package() {
    local name="$1" package="$packages_dir/$1" executable="$packages_dir/$1/$1.exe"
    if [ "$name" == "ffplay" ]; then
        executable="$package/bin/ffplay.exe"
        if [ -L "$package/bin" ] || [ -L "$package/README.txt" ] ||
           [ ! -f "$package/README.txt" ] || [ ! -s "$package/README.txt" ]; then
            echo "Error: Incomplete $name package: $package" >&2
            return 1
        fi
    elif [ "$name" == "zadig" ] && { [ -L "$package/LICENSE-LGPL" ] ||
         [ ! -f "$package/LICENSE-LGPL" ] || [ ! -s "$package/LICENSE-LGPL" ]; }; then
        echo "Error: Incomplete $name package: $package" >&2
        return 1
    fi
    if [ ! -d "$package" ] || [ -L "$executable" ] || [ -L "$package/LICENSE" ] ||
       [ ! -f "$executable" ] || [ ! -s "$executable" ] ||
       [ ! -f "$package/LICENSE" ] || [ ! -s "$package/LICENSE" ]; then
        echo "Error: Incomplete $name package: $package" >&2
        return 1
    fi
}
for name in WiFiManager ffplay zadig; do
    if [ -e "$packages_dir/$name" ] && ! validate_package "$name"; then
        exit 1
    fi
done

# Download and verify the latest WiFiManager release if it is not installed.
package_dir="$packages_dir/WiFiManager"
if [ ! -e "$package_dir" ]; then
    temp_dir="$(mktemp -d "$packages_dir/.wifimanager.XXXXXXXX")"
    if [ "$?" != "0" ] || [ -z "$temp_dir" ]; then
        echo "Error: Could not create a temporary WiFiManager directory in $packages_dir." >&2
        exit 1
    fi
    echo "Downloading the latest WiFiManager Windows x64 release from GitHub..."
    if ! curl -fsSL --proto '=https' --proto-redir '=https' \
        "https://api.github.com/repos/calanchenlins/WiFiManager/releases/latest" -o "$temp_dir/release.json"; then
        echo "Error: Could not obtain the latest WiFiManager release information." >&2
        exit 1
    fi
    release="$(jq -er '
        [.assets[] | select(.state == "uploaded" and
            (.name | type == "string" and test("^WiFiManager-[A-Za-z0-9._+-]+-win-x64\\.zip$")))] as $assets
        | if ($assets | length) == 1 then
            [.tag_name, $assets[0].name, $assets[0].browser_download_url, $assets[0].digest][]
          else error("Expected exactly one Windows x64 ZIP") end
        | select(type == "string")
    ' "$temp_dir/release.json")"
    if [ "$?" != "0" ]; then
        echo "Error: Invalid WiFiManager release information." >&2
        exit 1
    fi
    mapfile -t release_fields <<< "$release"
    if [ "${#release_fields[@]}" != "4" ]; then
        echo "Error: Missing WiFiManager release tag, URL, or digest." >&2
        exit 1
    fi
    tag="${release_fields[0]}"
    filename="${release_fields[1]}"
    url="${release_fields[2]}"
    digest="${release_fields[3]}"
    if [[ ! "$tag" =~ ^[A-Za-z0-9._+-]+$ ]] ||
       [ "$url" != "https://github.com/calanchenlins/WiFiManager/releases/download/$tag/$filename" ] ||
       [[ ! "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
        echo "Error: Invalid WiFiManager release tag, download URL, or SHA-256 digest." >&2
        exit 1
    fi
    if ! curl -fsSL --proto '=https' --proto-redir '=https' "$url" -o "$temp_dir/release.zip"; then
        echo "Error: Could not download WiFiManager: $url" >&2
        exit 1
    fi
    checksum="$(sha256sum < "$temp_dir/release.zip")"
    if [ "$?" != "0" ] || [ "${checksum%% *}" != "${digest#sha256:}" ]; then
        echo "Error: WiFiManager ZIP SHA-256 verification failed." >&2
        exit 1
    fi

    # Extract only flat regular files so ZIP paths cannot create links or directories.
    if ! unzip -Z -1 "$temp_dir/release.zip" > "$temp_dir/entries" ||
       ! unzip -Z -l "$temp_dir/release.zip" > "$temp_dir/listing"; then
        echo "Error: Could not read the WiFiManager ZIP." >&2
        exit 1
    fi
    if grep -Eq '^[bcdlps]' "$temp_dir/listing"; then
        echo "Error: WiFiManager ZIP contains a non-regular file." >&2
        exit 1
    fi
    if ! mkdir -- "$temp_dir/package"; then
        echo "Error: Could not create the temporary WiFiManager package." >&2
        exit 1
    fi
    declare -A entry_names
    while IFS= read -r entry || [ -n "$entry" ]; do
        if [[ ! "$entry" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]*$ ]] ||
           [ -n "${entry_names[${entry,,}]}" ]; then
            echo "Error: Unsafe or duplicate WiFiManager ZIP entry: $entry" >&2
            exit 1
        fi
        entry_names[${entry,,}]="present"
        if ! unzip -p "$temp_dir/release.zip" "$entry" > "$temp_dir/package/$entry"; then
            echo "Error: Could not extract WiFiManager ZIP entry: $entry" >&2
            exit 1
        fi
    done < "$temp_dir/entries"
    if [ ! -s "$temp_dir/package/WiFiManager.exe" ] || [ ! -s "$temp_dir/package/LICENSE" ]; then
        echo "Error: WiFiManager ZIP is missing its executable or license." >&2
        exit 1
    fi
    if ! jq -n --arg tag "$tag" --arg url "$url" --arg sha256 "${digest#sha256:}" \
        '{tag: $tag, url: $url, sha256: $sha256}' > "$temp_dir/package/.jtscratch-release.json" ||
       ! mv -nT -- "$temp_dir/package" "$package_dir" || [ -e "$temp_dir/package" ]; then
        echo "Error: Could not save the WiFiManager package in $package_dir." >&2
        exit 1
    fi
    if ! find "$temp_dir" -depth -delete; then
        echo "Error: Could not remove $temp_dir." >&2
        exit 1
    fi
    unset temp_dir
fi

# Download the Gyan release and verify its published checksum.
if [ ! -e "$packages_dir/ffplay" ]; then
    temp_dir="$(mktemp -d "$packages_dir/.ffplay.XXXXXXXX")" || {
        echo "Error: Could not create a temporary ffplay directory in $packages_dir." >&2
        exit 1
    }
    base_url="https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"
    echo "Downloading the latest Gyan FFmpeg release for ffplay..."
    if ! curl -fsSL --proto '=https' --proto-redir '=https' "$base_url.sha256" -o "$temp_dir/sha256" ||
       ! curl -fsSL --proto '=https' --proto-redir '=https' "$base_url" -o "$temp_dir/release.zip"; then
        echo "Error: Could not download FFmpeg or its checksum." >&2
        exit 1
    fi
    expected="$(tr -d '\r\n' < "$temp_dir/sha256")"
    actual="$(sha256sum < "$temp_dir/release.zip")" || {
        echo "Error: Could not calculate FFmpeg ZIP SHA-256." >&2
        exit 1
    }
    if [[ ! "$expected" =~ ^[0-9a-f]{64}$ ]] || [ "${actual%% *}" != "$expected" ]; then
        echo "Error: FFmpeg ZIP SHA-256 verification failed." >&2
        exit 1
    fi

    # Inspect the archive before extracting safe, uniquely named files and directories.
    if ! unzip -Z -1 "$temp_dir/release.zip" > "$temp_dir/entries" ||
       ! unzip -Z -l "$temp_dir/release.zip" > "$temp_dir/listing" ||
       grep -Eq '^[bclps]' "$temp_dir/listing"; then
        echo "Error: Invalid FFmpeg ZIP or non-regular entry." >&2
        exit 1
    fi
    mapfile -t executables < <(grep -E '^ffmpeg-[A-Za-z0-9._+-]+/bin/ffplay\.exe$' "$temp_dir/entries")
    if [ "${#executables[@]}" != "1" ]; then
        echo "Error: FFmpeg ZIP must contain exactly one ffplay executable." >&2
        exit 1
    fi
    root="${executables[0]%/bin/ffplay.exe}"
    if ! mkdir -- "$temp_dir/package"; then
        echo "Error: Could not create temporary ffplay package." >&2
        exit 1
    fi
    for entry in "bin/ffplay.exe" LICENSE README.txt; do
        if [ "$(grep -Fxc -- "$root/$entry" "$temp_dir/entries")" != "1" ]; then
            echo "Error: Missing or invalid FFmpeg ZIP entry: $entry" >&2
            exit 1
        fi
    done
    declare -A ffmpeg_entries
    while IFS= read -r entry || [ -n "$entry" ]; do
        if [ "$entry" == "$root/" ]; then
            continue
        fi
        relative="${entry#"$root"/}"
        normalized="${relative%/}"
        if [ "$relative" == "$entry" ] || [[ ! "$normalized" =~ ^[A-Za-z0-9._+/-]+$ ]] ||
           [[ "/$normalized/" == *"/../"* ]] || [[ "/$normalized/" == *"/./"* ]] ||
           [[ "$normalized" == *"//"* ]] || [ -n "${ffmpeg_entries[${normalized,,}]}" ]; then
            echo "Error: Unsafe or duplicate FFmpeg ZIP entry: $entry" >&2
            exit 1
        fi
        ffmpeg_entries[${normalized,,}]="present"
        if [[ "$entry" == */ ]]; then
            if ! mkdir -p -- "$temp_dir/package/$normalized"; then
                echo "Error: Could not create FFmpeg directory: $entry" >&2
                exit 1
            fi
        elif ! mkdir -p -- "$temp_dir/package/$(dirname -- "$relative")" ||
             ! unzip -p "$temp_dir/release.zip" "$entry" > "$temp_dir/package/$relative"; then
            echo "Error: Could not extract FFmpeg ZIP entry: $entry" >&2
            exit 1
        fi
    done < "$temp_dir/entries"
    if [ ! -s "$temp_dir/package/bin/ffplay.exe" ] ||
       [ ! -s "$temp_dir/package/LICENSE" ] || [ ! -s "$temp_dir/package/README.txt" ]; then
        echo "Error: FFmpeg ZIP is missing its executable, license, or README." >&2
        exit 1
    fi
    if ! printf '%s\n' "$expected" > "$temp_dir/package/archive.sha256" ||
       ! mv -nT -- "$temp_dir/package" "$packages_dir/ffplay" || [ -e "$temp_dir/package" ]; then
        echo "Error: Could not save the ffplay package." >&2
        exit 1
    fi
    if ! find "$temp_dir" -depth -delete; then echo "Error: Could not remove $temp_dir." >&2; exit 1; fi
    unset temp_dir
fi

# Download the latest Zadig release, its license, and verify its Windows signature.
if [ ! -e "$packages_dir/zadig" ]; then
    temp_dir="$(mktemp -d "$packages_dir/.zadig.XXXXXXXX")" || {
        echo "Error: Could not create a temporary Zadig directory in $packages_dir." >&2
        exit 1
    }
    echo "Downloading the latest Zadig release from GitHub..."
    if ! curl -fsSL --proto '=https' --proto-redir '=https' \
        https://api.github.com/repos/pbatard/libwdi/releases/latest -o "$temp_dir/release.json"; then
        echo "Error: Could not obtain Zadig release information." >&2
        exit 1
    fi
    release="$(jq -er '
        [.assets[] | select(.state == "uploaded" and (.name | test("^zadig-[0-9.]+\\.exe$")))] as $a
        | if ($a | length) == 1 then [.tag_name, $a[0].name, $a[0].browser_download_url][] else error("Expected one Zadig executable") end
    ' "$temp_dir/release.json")" || { echo "Error: Invalid Zadig release information." >&2; exit 1; }
    mapfile -t fields <<< "$release"
    tag="${fields[0]}"
    filename="${fields[1]}"
    url="${fields[2]}"
    if [ "${#fields[@]}" != "3" ] || [[ ! "$tag" =~ ^v[0-9.]+$ ]] ||
       [ "$url" != "https://github.com/pbatard/libwdi/releases/download/$tag/$filename" ]; then
        echo "Error: Invalid Zadig release tag or URL." >&2
        exit 1
    fi
    if ! mkdir -- "$temp_dir/package" ||
       ! curl -fsSL --proto '=https' --proto-redir '=https' "$url" -o "$temp_dir/package/zadig.exe" ||
       ! curl -fsSL --proto '=https' --proto-redir '=https' \
           "https://raw.githubusercontent.com/pbatard/libwdi/$tag/COPYING" -o "$temp_dir/package/LICENSE" ||
       ! curl -fsSL --proto '=https' --proto-redir '=https' \
           "https://raw.githubusercontent.com/pbatard/libwdi/$tag/COPYING-LGPL" -o "$temp_dir/package/LICENSE-LGPL"; then
        echo "Error: Could not download Zadig or its licenses." >&2
        exit 1
    fi
    if command -v wslpath >/dev/null 2>&1; then
        windows_path() { wslpath -w "$1"; }
    elif command -v cygpath >/dev/null 2>&1; then
        windows_path() { cygpath -w "$1"; }
    else
        echo "Error: WSL or Git Bash path conversion is required to verify Zadig." >&2
        exit 1
    fi
    if [ ! -s "$temp_dir/package/zadig.exe" ] || [ ! -s "$temp_dir/package/LICENSE" ] ||
       [ ! -s "$temp_dir/package/LICENSE-LGPL" ] ||
       ! helper_windows="$(windows_path "$script_dir/verify-zadig.ps1")" ||
       ! executable_windows="$(windows_path "$temp_dir/package/zadig.exe")" ||
       ! powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$helper_windows" "$executable_windows"; then
        echo "Error: Zadig signature or package verification failed." >&2
        exit 1
    fi
    if ! printf '%s\n%s\n' "$tag" "$url" > "$temp_dir/package/release.txt" ||
       ! mv -nT -- "$temp_dir/package" "$packages_dir/zadig" || [ -e "$temp_dir/package" ]; then
        echo "Error: Could not save the Zadig package." >&2
        exit 1
    fi
    if ! find "$temp_dir" -depth -delete; then echo "Error: Could not remove $temp_dir." >&2; exit 1; fi
    unset temp_dir
fi

# Reuse complete packages and atomically replace their generated assets.
for name in WiFiManager ffplay zadig; do
    package="$packages_dir/$name"
    executable="$package/$name.exe"
    if [ "$name" == "ffplay" ]; then executable="$package/bin/ffplay.exe"; fi
    validate_package "$name" || exit 1
    temp_asset="$(mktemp "$asset_dir/.$name.XXXXXXXX")" || {
        echo "Error: Could not create a temporary $name asset in $asset_dir." >&2
        exit 1
    }
    if ! cp -- "$executable" "$temp_asset" || ! mv -fT -- "$temp_asset" "$asset_dir/$name.exe"; then
        echo "Error: Could not copy $name to $asset_dir." >&2
        exit 1
    fi
    unset temp_asset
    echo "$name executable prepared: $asset_dir/$name.exe"
done
