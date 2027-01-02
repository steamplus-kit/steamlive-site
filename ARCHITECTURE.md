# SteamLive architecture

SteamLive is a Bun monorepo whose web process serves static pages and a JSON API from a SQLite read model. An external collector fetches Steam data, converts prices and writes that model. The website only queries it and adds deal roundup posts.

## Code map

| Path | Responsibility |
| --- | --- |
| `apps/web/server.mjs` | Routing, response cache, page metadata, API protection and static files |
| `apps/web/public/` | Browser pages and assets, served without a build step |
| `apps/web/scripts/` | Start scripts, post generation, tag sync and data export |
| `apps/web/test/` | Regression tests for queries, tags, posts, HTTP and security |
| `packages/core/src/config.mjs` | Settings shared by the server and every script |
| `packages/core/src/security.mjs` | Tickets, client IP, rate limiting and origin checks |
| `packages/core/src/store.mjs` | Read model queries and price rules |
| `packages/core/src/tags.mjs` | Community tag sidecar cache, filtering and Steam sync |
| `packages/core/src/news.mjs` | Roundup post storage, scheduling and deduplication |
| `packages/core/src/digest.mjs` | Game selection and text for roundup posts |
| `packages/core/src/price-alert-push.mjs` | RSS proxy to the separate price alert service |
| `packages/fx/src/` | Exchange rate and top-up quote logic shared with other projects and served by `apps/web` |
| `deploy/` | systemd and Windows Task Scheduler templates |

## Boundaries

- Use only Bun and Node-compatible built-in modules, plus internal workspace packages. The site must run on Windows, Linux and macOS without third-party npm dependencies or a build step.
- Never fetch Steam data or convert currencies on the server during a request. The collector owns both.
- Return 503 when the database is missing or incomplete. Never let SQLite create an empty file that looks ready.
- Keep unknown values as `null` from the database to the page. Never show a missing price or rating as `0`.
- Open the hub database read-only, and keep the site working without it.
- Check rate limits and credentials before opening the database.
- Send error details to the log only. Responses must not expose paths, SQL or stack traces.
- Resolve paths from the project root or configuration. Never hard-code a drive or system directory.
- Call protected endpoints through `apiFetch` in the browser, so tickets are attached and renewed.

## Core flows

**Page load.** The server fills a template from `apps/web/public/` with the base path, title and metadata. The browser then requests the data from `/api/*`.

**API request.** The server checks the rate limit and credentials, opens the read model and answers from memory when possible. An expired entry is returned at once while one background refresh replaces it, so no visitor waits for a slow aggregate query. Startup fills the cache for the main pages.

**Roundup post.** A script selects games and stores a post with a snapshot of their prices. Queries hide the post until its publish time, so scheduling needs no extra process.

**Currency page.** The browser fetches public exchange rates itself. The server supplies only the rates the collector used, for comparison.

**Random picks.** `/api/random` builds a seeded deck from a cached pool of discounted paid games in the selected region, weighted by rating and heat across either all discounts (`all`) or chosen Steam tag IDs (`type`, matching `any` or `all`). A seed keeps one deck stable across `offset` batches, and each response includes preset types with discounted counts so the picker needs no extra tag request. Preferred type IDs live in browser local storage; retired `fav` draws fall back to `all`.

**Price alerts.** The server forwards a fixed set of RSS paths to the price alert service on the same machine. Every other path under `/price-alert/` is rejected, which keeps that service's admin API private.

## Data and state

| Data | Writer |
| --- | --- |
| Games, prices, lows, regions and rates | Collector |
| `post` table | Roundup scripts; the server creates the table if it is missing |
| Query indexes | Server at startup |
| Weekly run markers in `meta` | `apps/web/scripts/weekly-digest.mjs` |
| Hub database | Its own external owner |
| Theme and currency preferences | The visitor's browser |

The response cache and rate limit counters live in memory. They reset on restart and are not shared between processes.

## Verification

`bun test` runs against temporary databases and local server processes. It covers query rules, tag filtering, post scheduling, caching, API protection and input handling. Check page layout and themes, browser exchange rate sources, and the deployment templates by hand.

## Subjects

| Document | When to read |
| --- | --- |
| [Read model](docs/architecture/read-model.md) | Changing queries, price rules, posts or the collector's output |
| [API protection](docs/architecture/api-protection.md) | Changing authentication, rate limits, proxy handling or the RSS proxy |
