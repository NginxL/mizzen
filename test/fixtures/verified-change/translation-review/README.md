# Lantern Handbook fixture

The original, local fixture models the [Docusaurus i18n docs layout](https://docusaurus.io/docs/i18n/introduction).
The `docusaurus/` source contains two English docs (lantern and batteries), one French lantern translation under
`i18n/`, and one UI message catalog. The migration preview shows the localized page and reports both lack of review
evidence and the unsupported catalog. `expected-migration.txt` lists these decisions and their source positions.

The `site/` source is the corresponding small Mizzen site with the review entered explicitly. It contains authored
English and French content, a requested `fr-CA` locale that falls back to `fr`, an untranslated batteries page,
and an English-only `v1` snapshot of the lantern page using the same translation key. `revisions/lantern.md` edits
only the current English source. The current French review (and its `fr-CA` fallback) changes from verified to stale;
`v1` is independent. `failures/` replaces the review declaration with a bad hash and adds an unsupported HTML doc.

`expected-before.json`, `expected-after.json`, and `expected-failure.json` record the ordered projection
`[version, id, requested locale, resolution status, resolved locale, resolved URL, review state, reason]` and
the positioned diagnostics `[id, severity, file, line, column]`. All files are synthetic and need no external service.
