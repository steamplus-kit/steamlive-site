@echo off
rem Start SteamLive on Windows. Reads .env / environment variables from project root.
setlocal
set "APP_DIR=%~dp0.."
if not defined NODE_BIN set "NODE_BIN=node"
pushd "%APP_DIR%"
"%NODE_BIN%" server.mjs %*
set "EXIT_CODE=%ERRORLEVEL%"
popd
endlocal & exit /b %EXIT_CODE%
