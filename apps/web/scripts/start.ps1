# Start SteamLive on Windows PowerShell or PowerShell 7+. Reads .env from project root.
# Uses $args directly so flags like --port=19001 / --base=/steamlive pass straight to Bun.
$ErrorActionPreference = 'Stop'
$AppDir = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
Push-Location $AppDir
try {
    $bunBin = if ($env:BUN_BIN) { $env:BUN_BIN } else { 'bun' }
    & $bunBin (Join-Path $AppDir 'apps\web\server.mjs') @args
    $code = $LASTEXITCODE
} finally {
    Pop-Location
}
exit $code