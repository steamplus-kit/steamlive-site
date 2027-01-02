#!/usr/bin/env sh
# Start SteamLive on Linux/macOS. Reads .env / environment variables from project root.
set -eu
APP_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
cd "$APP_DIR"
BUN_BIN="${BUN_BIN:-bun}"
exec "$BUN_BIN" apps/web/server.mjs "$@"
