# API protection

API protection raises the cost of bulk copying while keeping the public pages open without an account. It is off by default for local use. Setup steps are in [Deployment](../deployment.md#protect-a-public-site).

## Modes

| Mode | Intended caller | Credential |
| --- | --- | --- |
| Token | Private servers | A fixed token sent with each request |
| Ticket | Public website visitors | A short-lived ticket the page fetches by itself |

Both modes can be active together, and either credential is then accepted. With only a token configured, pages open but cannot load data, because the token is never sent to a browser.

The reasons for tickets are in [Browser API access uses short-lived tickets](../decisions/browser-api-tickets.md).

## Invariants

- Never place the token or the signing secret in a page or asset.
- Bind each ticket to the client IP and User-Agent, and reject it after expiry.
- Issue tickets only to requests with matching browser origin headers, under their own rate limit.
- Compare credentials in constant time.
- Mark API responses private when protection is on, so shared caches do not serve them to others.
- Keep `/health` outside authentication and rate limits, and keep file paths out of it by default.
- Clamp numeric input before it reaches SQLite, and bind user input instead of joining it into SQL.
- Serve only allowed file types from inside `apps/web/public/` and the allowlisted shared assets from `packages/fx/src/`.

## Client IP

Rate limits and tickets depend on the client IP. By default it is the socket address, which a client cannot forge.

Behind a reverse proxy every visitor shares the proxy's address, so proxy trust must be enabled. The server then reads the last `X-Forwarded-For` entry, which the nearest proxy adds. Enable this only when clients cannot reach the server directly.

With two or more proxies in front, the last entry is another proxy. The nearest one must restore the real client IP first.

## RSS proxy

The RSS proxy always connects to the local machine and accepts only fixed feed names or a hexadecimal subscription token. It answers other origins because feeds are public. API authentication and rate limits do not cover it.

## Limits

Tickets stop plain scripts, cross-site use and replay from another machine. They do not stop a program that runs a full browser. Add bot protection at a CDN or reverse proxy when that matters.
