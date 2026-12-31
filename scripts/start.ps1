# Start SteamLive on Windows PowerShell or PowerShell 7+. Reads .env from project root.
# Uses $args directly so flags like --port=19001 / --base=/steamlive pass straight to Node.
$ErrorActionPreference = 'Stop'
$AppDir = Split-Path -Parent $PSScriptRoot
Push-Location $AppDir
try {
    $nodeBin = if ($env:NODE_BIN) { $env:NODE_BIN } else { 'node' }
    & $nodeBin (Join-Path $AppDir 'server.mjs') @args
    $code = $LASTEXITCODE
} finally {
    Pop-Location
}
exit $code