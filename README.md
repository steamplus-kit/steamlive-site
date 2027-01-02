<h1 align="center">SteamLive</h1>

<p align="center">
  <strong>English</strong> |
  <a href="docs/readme/README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  A self-hosted website for Steam deals, regional prices and region-locked games. It runs on Bun and SQLite as a workspace monorepo with no third-party npm dependencies. See it live at <a href="https://steamvault.cn/">steamvault.cn</a>.
</p>

SteamLive displays data and does not collect it. A separate collector, not included here, must fill the SQLite database described in [Read model](docs/architecture/read-model.md).

## Features

- Browse and filter current deals with a discount-strength slider (in 折 units and percentage off), quick discount presets, historical-low toggle, genre, price and rating filters, and share the filtered URL.
- Filter discounted deals and the region-locked catalog by Steam community tags: include/exclude mode, multi-tag AND (all) or OR (any) matching, preset gameplay tag groups, and bilingual tag search.
- Rank games by players, discount, rating or historical low.
- Draw random discounted picks (on-sale paid games in the selected region) either across all discounts weighted by rating and heat or by chosen preference types; preferences are saved in the browser.
- Compare one game's price across every collected region.
- List games that are not sold in the China region, with prices from elsewhere.
- Convert currencies and check whether a wallet top-up quote is fair.
- Publish scheduled deal roundups generated from the database.
- Link visitors to price alerts through Telegram, RSS or Discord.

The interface is in Simplified Chinese.

## Run locally

You need Bun 1.2 or later. There are no third-party packages to download or build steps to run.

1. Get the code, link the local workspaces and create a configuration file:

   ```sh
   git clone https://github.com/steamplus-kit/steamlive-site.git
   cd steamlive-site
   bun install
   cp .env.example .env
   ```

2. Put the collector's database at `data/steamlive.sqlite`, or set `STEAMLIVE_DB` in `.env`.
3. Start the server from the repository root:

   ```sh
   bun run start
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
| `STEAMLIVE_TAGS_DB` | Point to the community-tag sidecar database (defaults to `steamlive-tags.sqlite` next to `STEAMLIVE_DB`); cached tags live in a separate WAL SQLite file so the collector-owned schema is untouched |
| `STEAMLIVE_NO_TAG_SYNC` | Set to `1` to disable background tag fetching from Steam's public tag APIs (existing cached tags still work) |
| `STEAMLIVE_API_SECRET` | Protect the API of a public website |
| `STEAMLIVE_API_TOKEN` | Protect the API for server-to-server use |
| `STEAMLIVE_RATE_LIMIT_RPM` | Limit API requests per client IP |

Keep secrets in `.env` or the environment, because other local users can read command-line flags. Protection and rate limiting are off by default, so read [Deployment](docs/deployment.md) before exposing the site.

## Content scripts

Run these from the repository root. `--dryRun` previews a post without publishing it.

```sh
bun apps/web/scripts/make-digest.mjs --list-themes
bun apps/web/scripts/make-digest.mjs --theme=under10 --dryRun
bun apps/web/scripts/weekly-digest.mjs --dryRun
bun apps/web/scripts/export-games-jsonl.mjs --out=./dist/games.jsonl.gz
bun apps/web/scripts/sync-tags.mjs --scope=deals
```

The first three list themes, create one roundup and create the weekly set. The fourth exports every game as compressed NDJSON. `sync-tags.mjs` pre-populates or refreshes the Steam community tag cache (`--scope=all` also covers non-discounted games); the server also refreshes tags in the background on startup and on a schedule.

### Filter API parameters

`/api/deals` additionally accepts `minDiscount` and `maxDiscount` (discount percentage range, 0–100), `lowOnly=1` (price at observed low), `tags` (comma-separated Steam tag IDs), `tagMode` (`all` default or `any`), `excludeTags` (comma-separated tag IDs), and `tagGroups` (comma-separated preset group keys from `/api/tags`). `/api/locked` accepts the same `tags`, `tagMode`, `excludeTags` and `tagGroups` parameters. `GET /api/tags` returns the tag dictionary with occurrence counts, preset gameplay groups and cache sync status.

`GET /api/random` draws from discounted paid games in `region`: `mode=all` (default, weighted by rating and heat) or `mode=type` (pass `tags` as comma-separated Steam tag IDs and `tagMode=any` default or `all` to require every selected type). It also accepts `minDiscount` (0–95), `seed`, `offset` and `size` (1–24, default 24). Every response includes `types`, the preset type list with discounted game counts per type, so the type picker needs no extra request. `mode=fav` is retired and falls back to `all`.

## Development

Run the tests from the repository root. They use temporary databases and never touch real data.

```sh
bun test
```

Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing code and [AGENTS.md](AGENTS.md) for working rules. Report bugs and ideas in [GitHub Issues](https://github.com/steamplus-kit/steamlive-site/issues).

## License

This repository does not include a license file, so no reuse terms are granted.

SteamLive is not affiliated with Valve. Steam and game names and artwork belong to Valve and their respective owners.
