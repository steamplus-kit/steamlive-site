@echo off
rem Start SteamLive on Windows. Reads .env from project root.
setlocal
for %%I in ("%~dp0..\..\..") do set "APP_DIR=%%~fI"
if not defined BUN_BIN set "BUN_BIN=bun"
pushd "%APP_DIR%"
"%BUN_BIN%" apps\web\server.mjs %*
set "EXIT_CODE=%ERRORLEVEL%"
popd
endlocal & exit /b %EXIT_CODE%
