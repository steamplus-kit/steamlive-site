# Deployment

Run SteamLive as a local service and put a reverse proxy in front of it. Keep `STEAMLIVE_HOST` at `127.0.0.1` so visitors can reach it only through the proxy.

## Protect a public site

API protection and rate limits are off by default. Add these settings to the service's environment file:

```dotenv
STEAMLIVE_API_SECRET=<random value>
STEAMLIVE_TRUST_PROXY=1
STEAMLIVE_RATE_LIMIT_RPM=120
```

Generate the secret with `openssl rand -hex 32`, or in PowerShell:

```powershell
[guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
```

- Enable `STEAMLIVE_TRUST_PROXY` only behind a proxy that sets `X-Forwarded-For`. Without it, all visitors share one rate limit.
- If another CDN or proxy sits in front, make the nearest proxy restore the real client IP first.
- Do not use `STEAMLIVE_API_TOKEN` alone on a public site, because its pages cannot load data.

See [API protection](architecture/api-protection.md) for what this does and does not stop.

## Linux with systemd

The [service template](../deploy/systemd/steamlive.service) expects the code in `/opt/steamlive` and Bun at `/usr/local/bin/bun`.

1. Create the service account, the code directory, workspace links and writable directories:

   ```sh
   sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin steamlive
   sudo git clone https://github.com/steamplus-kit/steamlive-site.git /opt/steamlive
   sudo -u steamlive /usr/local/bin/bun install --frozen-lockfile --cwd /opt/steamlive
   sudo install -d -o steamlive -g steamlive /opt/steamlive/data /opt/steamlive/logs
   ```

2. Create the environment file, then edit it with the settings above:

   ```sh
   sudo install -d /etc/steamlive
   sudo install -m 640 -g steamlive /opt/steamlive/.env.example /etc/steamlive/steamlive.env
   sudoedit /etc/steamlive/steamlive.env
   ```

3. Put `steamlive.sqlite` and the optional `hub.sqlite` in `/opt/steamlive/data`, writable by the `steamlive` user.
4. Install and start the service:

   ```sh
   sudo cp /opt/steamlive/deploy/systemd/steamlive.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now steamlive
   ```

5. Check that `ready` is `true`:

   ```sh
   curl -s http://127.0.0.1:19001/steamlive/health
   ```

To store data elsewhere, set `STEAMLIVE_DATA_DIR` and update `ReadWritePaths` in the unit. Every listed directory must exist, or the service will not start. Read logs with `journalctl -u steamlive -f`.

## Windows

1. Put the code in a directory such as `D:\apps\steamlive`, run `bun install --frozen-lockfile`, and create `.env` there from `.env.example`.
2. Register a startup task from an elevated PowerShell in that directory. Add `-WhatIf` to preview it:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\register-task.ps1 -DataDir "D:\data\steamlive"
   ```

3. Start it now instead of waiting for the next boot:

   ```powershell
   Start-ScheduledTask -TaskName "SteamLive-App"
   ```

The task runs as `SYSTEM`. Restrict access to `.env`, because it holds the secrets. To run without a task, use `apps\web\scripts\start.cmd`.

## Reverse proxy

Keep the `/steamlive` prefix when forwarding. For Nginx:

```nginx
location /steamlive/ {
    proxy_pass http://127.0.0.1:19001;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

Do not add a path or trailing slash to `proxy_pass`, or Nginx will rewrite the prefix.

For IIS with ARR and URL Rewrite, match `^steamlive(/.*)?$` and rewrite to `http://127.0.0.1:19001/{R:0}`. Make sure ARR forwards `X-Forwarded-For`.

## Weekly roundup posts

Schedule `apps/web/scripts/weekly-digest.mjs` once a week. It skips a week it has already handled. On Linux, edit the service user's schedule with `sudo crontab -u steamlive -e`:

```cron
STEAMLIVE_ENV_FILE=/etc/steamlive/steamlive.env
15 14 * * 0 cd /opt/steamlive && /usr/local/bin/bun apps/web/scripts/weekly-digest.mjs >> logs/weekly-digest.log 2>&1
```

Scripts do not read the systemd environment file by themselves, so keep the first line. On Windows, create a weekly task that runs the script from the site directory.

When the database is outside `data\`, also set `STEAMLIVE_DATA_DIR` in `.env`, because `-DataDir` applies only to the server task.

## Price alerts

Price alerts need [steam-price-alert](https://github.com/steamplus-kit/steam-price-alert) running on the same machine. Set `STEAMLIVE_PUSH_PORT` if it does not use the default port, and `STEAMLIVE_PUSH_RSS_BASE` to your own public feed address. Without the service, the site works but feeds return 502.
