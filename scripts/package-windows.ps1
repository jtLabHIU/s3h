# Create an unpacked Windows package without changing an existing output on build failure.
param([switch]$Overwrite, [switch]$CheckRunning)

$ErrorActionPreference = 'Stop'
$directory = Split-Path -Parent $PSScriptRoot
$builder = Join-Path $directory 'node_modules\.bin\electron-builder.cmd'
$output = Join-Path $directory 'jtS3H-win32-x64'

# Refuse to touch an output whose executables are running.
function Assert-OutputIsNotRunning {
    if (-not (Test-Path -LiteralPath $output -PathType Container)) { return }
    $running = @()
    foreach ($executable in Get-ChildItem -LiteralPath $output -Filter '*.exe' -File -Recurse) {
        # Windows denies write access to a running executable, even one started by another user.
        try {
            [IO.File]::Open($executable.FullName, 'Open', 'Write', 'ReadWrite, Delete').Dispose()
        }
        catch [UnauthorizedAccessException] {
            # A read-only file does not mean that it is running.
        }
        catch [IO.IOException] {
            $running += $executable.FullName
        }
    }
    if ($running.Count -gt 0) {
        throw "The existing jtS3H package is running or in use. Close it and try again: $($running -join ', ')"
    }
}

# Let callers check before a long build without packaging anything.
if ($CheckRunning) {
    Assert-OutputIsNotRunning
    exit 0
}

if (-not (Test-Path -LiteralPath $builder -PathType Leaf)) {
    throw 'Windows electron-builder is missing. Install the s3h dependencies with Windows npm.'
}

function Assert-OutputIsReplaceable {
    $item = Get-Item -LiteralPath $output -Force -ErrorAction SilentlyContinue
    if ($null -ne $item) {
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $item.PSIsContainer) {
            throw "Refusing to overwrite a link or non-directory: $output"
        }
        if (-not $Overwrite) {
            throw "Output already exists and will not be overwritten: $output"
        }
    }
}

Assert-OutputIsReplaceable
Assert-OutputIsNotRunning
$temporary = Join-Path $directory ('.jts3h-build-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temporary -ErrorAction Stop | Out-Null
try {
    Push-Location -LiteralPath $directory
    try {
        & $builder --win --dir --x64 --publish never "--config.directories.output=$temporary"
        if ($LASTEXITCODE -ne 0) { throw "electron-builder failed with exit code $LASTEXITCODE." }
    }
    finally {
        Pop-Location
    }
    $package = Join-Path $temporary 'win-unpacked'
    if (-not (Test-Path -LiteralPath (Join-Path $package 'jtS3H.exe') -PathType Leaf) -or
        -not (Test-Path -LiteralPath (Join-Path $package 'resources\app\asset') -PathType Container)) {
        throw 'electron-builder did not produce the expected unpacked jtS3H files.'
    }
    Assert-OutputIsReplaceable
    Assert-OutputIsNotRunning
    if (Test-Path -LiteralPath $output) { Remove-Item -LiteralPath $output -Recurse -Force }
    Move-Item -LiteralPath $package -Destination $output
}
finally {
    Remove-Item -LiteralPath $temporary -Recurse -Force
}
