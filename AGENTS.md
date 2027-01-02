# SteamLive

SteamLive is a Bun monorepo website that displays Steam deals from a SQLite read model. Read [ARCHITECTURE.md](ARCHITECTURE.md) before coding, then the relevant subjects.

## Principles

- Keep the project free of third-party npm dependencies and build steps.
- Show missing data as missing. Never invent a price, rating or date.
- Treat the database tables as a contract with an external collector, and never change their meaning only on this side.
- Keep site text in Simplified Chinese.

## Working with the user

- Confirm before adding a dependency, changing a public URL or API response, or weakening API protection.
- Commit, push and publish only when asked. Preparing a release or editing documents does not authorize publishing.
- Never commit databases, logs, `.env` files or real secrets.

## Verification

- Run the tests described in [README Development](README.md#development) after code changes.
- Use temporary databases in tests. Never read or write a real one.
- Check changed pages in a browser at desktop and phone widths, in light and dark modes.
- For document-only changes, check format, links and sizes.

## Documentation

- Update a document only when a fact its reader needs changes, and repair the documents you touch.
- Write purpose, boundaries and reasons. Leave names, fields, defaults and step-by-step behavior to the code.
- Keep each fact in one document and link to it from others. Avoid labels that restate a heading.
- Keep READMEs and subjects within 16 KiB, `ARCHITECTURE.md` within 12 KiB, and decision notes and this file within 4 KiB.
- Keep `README.md` and its translations under `docs/readme/` equivalent. Write other documents and new code comments in English.
- Record user-visible changes in `changelog.d/`, following [its format](changelog.d/README.md). Never add them directly to `CHANGELOG.md`.
- Search `docs/decisions/` before a costly technical choice. Add a note only when real alternatives existed and reversing the choice is costly.
- Add a test only for behavior whose failure matters and that existing tests miss, never to restate a decision.
- Track planned work in GitHub Issues, not in roadmap files.
- Keep documentation on the code branch and reconcile it during merges.
