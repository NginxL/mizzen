# Version Archive Migration Fixture

Original local fixture for `acc-030-version-archive-migration` (#1577), modeling a [Docusaurus versioned documentation](https://docusaurus.io/docs/versioning) source tree with two released snapshots (`2.0` default and `1.0` archived) plus `current` working docs.

## Expected inventory

- `site/versions.json`: declares `["2.0", "1.0"]` (`v2.0` default, `v1.0` old/archived).
- `site/docusaurus.config.js`: sets `routeBasePath: "docs"`, `lastVersion: "2.0"`, and explicit banners (`none` for `2.0`, `unmaintained` for `1.0`, `unreleased` for `current`).
- `site/versioned_docs/version-2.0/guide/install.md`: default release page, canonical at `/docs/guide/install/` and aliased at `/docs/v2.0/guide/install/` with `banner: "none"`.
- `site/versioned_docs/version-1.0/guide/install.md`: archived page, keeps `/docs/v1.0/guide/install/`, `banner: "unmaintained"`, `equivalentStatus: "matched"`, `equivalentUrl: "/docs/guide/install/"`.
- `site/versioned_docs/version-1.0/guide/legacy-auth.md`: archived-only page, keeps `/docs/v1.0/guide/legacy-auth/`, `banner: "unmaintained"`, `equivalentStatus: "missing"`, `equivalentUrl: "/docs/"` (explicit documented destination).
- `site/docs/guide/install.md`: `current` draft page, `banner: "unreleased"`, `equivalentStatus: "matched"`, `equivalentUrl: "/docs/guide/install/"`.
- `site/versioned_sidebars/version-1.0-sidebars.js`: unsupported dynamic JS sidebar reported explicitly as `version-archive.unsupported-file` (`manual` in accuracy).
- `invalid/versions.json`: malformed `versions.json` triggering `version-archive.invalid-versions`.
