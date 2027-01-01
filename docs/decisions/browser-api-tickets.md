# Browser API access uses short-lived tickets

## Problem

The public pages need the JSON API without a login, but an open API lets any script copy the whole dataset. Anything sent to the page can also be read by a scraper.

## Decision

The server issues short-lived signed tickets to requests that look like they come from its own pages. Each ticket is bound to the client IP and User-Agent. The server stores no sessions, and the signing secret never leaves it.

## Alternatives considered

- **Fixed token in the page:** the simplest option, but anyone can read it from the source and reuse it anywhere. It remains available for server-to-server calls only.
- **Open API with rate limits only:** needs no credentials, but still allows slow copying and use from other websites. Rate limits work alongside tickets instead.

## Consequences

- Direct scripts, cross-site requests and tickets copied to another machine are rejected.
- A visitor whose IP changes needs a new ticket, which the page requests automatically.
- A scraper running a full browser still gets through.
- Reconsider this if such scraping becomes a real cost, or if the site gains user accounts.
