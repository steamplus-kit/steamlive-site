# Read model

The read model is the contract between the external collector and the website. The collector does the expensive work ahead of time, so the website can answer with local queries.

## Tables

The site is ready only when all required tables exist.

| Table | Contents | Required |
| --- | --- | --- |
| `game` | One row per game: names, artwork, ratings and player counts | Yes |
| `price` | One row per game and region, in local currency and CNY | Yes |
| `low` | Lowest price the collector has observed per game and region | Yes |
| `region` | Region names, currencies and display order | Yes |
| `meta` | Collection time and other key-value state | Yes |
| `run` | Collection history | Yes |
| `fx` | Exchange rates used for the CNY prices | No |
| `free_game`, `upcoming` | Free and upcoming games on the home page | No |
| `post` | Roundup posts, created by this repository | No |

This repository has no collector schema file. The fixtures in [`apps/web/test/api.test.mjs`](../../apps/web/test/api.test.mjs) show the columns the queries expect.

The optional hub database supplies the region-locked list, extra game details and external historical lows. Without it, the locked page lists only games priced elsewhere but absent from the China region.

## Price rules

- Compare regions by the stored CNY price. Converting at request time would make results disagree with the collected snapshot.
- A missing CNY price is `null` and never takes part in price sorting.
- For the China region, judge historical lows against IsThereAnyDeal data from the hub database when it exists. The site's own observations start too late to prove a real low.
- Allow a small tolerance in that comparison, because the external prices are often rounded.
- Fall back to the observed low for other regions and for games without external data.

## Posts

- Store the selected games as a snapshot. A published post must not change when prices do.
- Hide a post from every list, page and API until its publish time.
- Reject a post whose content repeats an existing one, unless the author explicitly allows it.
- Generate the weekly set once per ISO week, so a repeated scheduled run is harmless.

## Writes

The server opens the main database for writing because it creates the `post` table and two query indexes. Queries still work without the indexes, only slower. Post scripts wait for a busy database, since the collector may be writing at the same time.
