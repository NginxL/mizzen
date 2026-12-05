# Version Archive Migration

Preview and migrate [Docusaurus versioned documentation](https://docusaurus.io/docs/versioning) archives into Mizzen with canonical URLs, version banners, equivalent-page links, and an explicit fallback destination for pages with no equivalent in the default version:

```sh
mizzen import version-archive site --missing-equivalent /docs/ --base ""
mizzen import version-archive site --missing-equivalent /docs/ --out out-site
```

The command always previews as JSON without modifying the source tree. With `--out <dir>`, it writes **new** `_data/versions.yml` and `_data/version-archives.json` files when there are no error diagnostics; it never overwrites existing files or reads the network. Exit codes: `0` when no error diagnostics are emitted (warnings for missing equivalents or unsupported optional files still preview cleanly), `1` when error diagnostics block clean migration (no files written), `2` on bad arguments or I/O failure.

## Version 1 contract

The installed `@velella/mizzen/version-archive` entry exports `previewVersionArchive(input)`, and `@velella/mizzen/contracts` exports `VERSION_ARCHIVE_MIGRATION_VERSION` (`1`) and the TypeScript contract types.

`previewVersionArchive` is pure and deterministic:

- `format`: `1`
- `defaultVersion`: normalized default Mizzen version folder (e.g. `"v2.0"`)
- `missingEquivalentUrl`: normalized explicit fallback destination URL for archived pages missing an equivalent in `defaultVersion`
- `versions`: per-version summary (`version`, `sourceName`, `state`, `banner`, `pageCount`), sorted with `default` first, then `old` in version order, then `current`
- `routes`: deterministic routes sorted by `(version ?? "~", path, source)` where every route carries `source`, `destination`, `version`, `state`, `path`, `url`, `canonicalUrl`, `banner`, `equivalentStatus` (`"matched"` or `"missing"`), `equivalentUrl`, and 1-based `pos`
- `versionsYml`: `{ path: "_data/versions.yml", contents }` — deterministic UTF-8 YAML with LF endings
- `archiveManifest`: `{ path: "_data/version-archives.json", contents }` — deterministic UTF-8 JSON with LF endings and no timestamps
- `diagnostics`: positioned `version-archive.*` findings sorted by `(file, line, column, id)`
- `accuracy`: standard import accuracy report (`full`, `approximate`, `manual`)

## Compatibility boundary and positioned diagnostics

| Concept | Docusaurus source | Mizzen migration behavior |
| --- | --- | --- |
| Default version | First entry in `versions.json` or `lastVersion` in `docusaurus.config.*` | State `"default"`, `banner: "none"`, served at unprefixed canonical URL and aliased at `/<base>/<routeBasePath>/<version>/...` with `canonicalUrl` pointing to the unprefixed canonical URL. |
| Archived versions | Remaining entries in `versions.json` and `versioned_docs/version-<name>/` | State `"old"`, `banner: "unmaintained"` (unless overridden), keeps its versioned URL `/<base>/<routeBasePath>/<version>/...` and its own `canonicalUrl`. |
| Current docs | `docs/` (unreleased working docs) | State `"current"`, `banner: "unreleased"` (unless overridden). |
| Equivalent-page links | Matching path inside `defaultVersion` (after optional `renames`) | `equivalentStatus: "matched"` and `equivalentUrl` set to the default version's canonical URL. |
| Missing equivalents | Page present only in an archived version | `equivalentStatus: "missing"` and `equivalentUrl` set to the explicit `missingEquivalentUrl`; reported as a `version-archive.missing-equivalent` warning at the page's `SourcePos` and marked `approximate` in `accuracy`. |
| Unsupported content | Dynamic JS/TS `versioned_sidebars/*.js` or unrecognized files | Reported as `version-archive.unsupported-file` warning/error at line 1 and marked `manual` with `destination` omitted in `accuracy`. |

Invalid `versions.json` (`version-archive.invalid-versions`), invalid `base` (`version-archive.invalid-base`), invalid `missingEquivalentUrl` (`version-archive.invalid-destination`), unknown banner values (`version-archive.unsupported-banner`), and missing `defaultVersion` (`version-archive.default-missing`) are reported as positioned error diagnostics.

## Release acceptance

`acc-030-version-archive-migration` in `release/scope.json` runs this public scenario from the candidate and published package. It loads the fixture in `test/fixtures/verified-change/version-archive-migration/`, verifies that archived `v1.0` pages keep their URLs (`/docs/v1.0/guide/install/` and `/docs/v1.0/guide/legacy-auth/`), that `legacy-auth.md` uses the documented missing-equivalent destination `/docs/`, that banners and canonical URLs match the contract, that `_data/versions.yml` and `_data/version-archives.json` are reproducible, and that malformed `versions.json` is rejected with a positioned diagnostic.
