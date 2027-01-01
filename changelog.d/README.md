# Changelog fragments

Add one kebab-case Markdown file here for each user-visible change, such as `filter-deals-by-genre.md`. Merge related work into one fragment.

```markdown
### Added

- Filter deals by genre. (#12 by @alice)
```

- Use only the headings `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed` and `Security`, at level three.
- Write one sentence of at most 120 characters per bullet, describing what users notice.
- End with the issue or pull request numbers and their authors, when there are any.
- Start breaking changes with `Breaking:` under `Changed` or `Removed`.
- Leave out refactors, tests, tooling and documentation.

To prepare a release, rewrite `CHANGELOG.md` from these fragments as a single version section, then delete the fragments. Keep this file.
