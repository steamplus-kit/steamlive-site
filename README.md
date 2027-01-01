<h1 align="center">SteamLive</h1>

<p align="center">
  <strong>English</strong> |
  <a href="docs/readme/README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  A self-hosted website for Steam deals, regional prices and region-locked games. It runs on Node.js and SQLite with no npm dependencies. See it live at <a href="https://steamvault.cn/">steamvault.cn</a>.
</p>

SteamLive displays data and does not collect it. A separate collector, not included here, must fill the SQLite database described in [Read model](docs/architecture/read-model.md).

## Features

- Browse and filter current deals by discount, genre, price and rating, and share the filtered URL.
- Rank games by players, discount, rating or historical low.
- Compare one game's price across every collected region.
- List games that are not sold in the China region, with prices from elsewhere.
- Convert currencies and check whether a wallet top-up quote is fair.
- Publish scheduled deal roundups generated from the database.
- Link visitors to price alerts through Telegram, RSS or Discord.

The interface is in Simplified Chinese.

## Run locally

You need Node.js 22.5 or later. There is nothing to install or build.

1. Get the code and create a configuration file:

   ```sh
   git clone https://github.com/steamplus-kit/steamlive-site.git
   cd steamlive-site
   cp .env.example .env
   ```

2. Put the collector's database at `data/steamlive.sqlite`, or set `STEAMLIVE_DB` in `.env`.
3. Start the server from the repository root:

   ```sh
   node server.mjs
   ```

4. Open <http://127.0.0.1:19001/steamlive/>.

The site returns 503 while the database is missing. Check `/steamlive/health`: `ready` is `true` once the database is usable.

## Configuration

Settings come from command-line flags, then environment variables, then `.env`, then defaults. [`.env.example`](.env.example) describes the common ones.

| Setting | Use it to |
| --- | --- |
| `STEAMLIVE_HOST`, `STEAMLIVE_PORT` | Change the listening address |
| `STEAMLIVE_BASE` | Change the `/steamlive` URL prefix; use `/` for the domain root |
| `STEAMLIVE_DB` | Point to the main database |
| `STEAMLIVE_HUB_DB` | Point to the optional database of region-locked games |
| `STEAMLIVE_API_SECRET` | Protect the API of a public website |
| `STEAMLIVE_API_TOKEN` | Protect the API for server-to-server use |
| `STEAMLIVE_RATE_LIMIT_RPM` | Limit API requests per client IP |

Keep secrets in `.env` or the environment, because other local users can read command-line flags. Protection and rate limiting are off by default, so read [Deployment](docs/deployment.md) before exposing the site.

## Content scripts

Run these from the repository root. `--dryRun` previews a post without publishing it.

```sh
node scripts/make-digest.mjs --list-themes
node scripts/make-digest.mjs --theme=under10 --dryRun
node scripts/weekly-digest.mjs --dryRun
node scripts/export-games-jsonl.mjs --out=./dist/games.jsonl.gz
```

The first three list themes, create one roundup and create the weekly set. The last exports every game as compressed NDJSON.

## Development

Run the tests from the repository root. They use temporary databases and never touch real data.

```sh
npm test
```

Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing code and [AGENTS.md](AGENTS.md) for working rules. Report bugs and ideas in [GitHub Issues](https://github.com/steamplus-kit/steamlive-site/issues).

## License

This repository does not include a license file, so no reuse terms are granted.

SteamLive is not affiliated with Valve. Steam and game names and artwork belong to Valve and their respective owners.
