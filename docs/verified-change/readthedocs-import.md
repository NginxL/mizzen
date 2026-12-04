# Read the Docs Configuration Import

Status: version 1, specified for 0.3.0 (`030-readthedocs-import`, #1674, #1677, #1682). This note fixes the public
contract; the parser compiles into the package as `dist/import/readthedocs/config.js`, the importer as
`dist/import/readthedocs/index.js`, and the types ship from `@velella/mizzen/contracts` with
`READTHEDOCS_CONFIG_VERSION`.

Read the Docs builds documentation from a source repository and a host configuration file. That file decides which
folder the docs live in, which Sphinx builder writes the URLs, which tool versions run the build, and which extra
formats or submodules the host adds. Only the first two have a Mizzen equivalent. The import reads the file as data so
every other setting appears, with its line, in the accuracy report instead of being dropped.

Parsing is local and deterministic: one file's text in, one document out. No clock, network, environment, or file read
decides a value, and the same text gives the same document bytes in any run.

## Version boundary

- `READTHEDOCS_CONFIG_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 reads a Read the Docs configuration file with `version: 2`. A file that declares any other version is
  refused with `readthedocs.version`, because the v1 file means different keys.
- The keys version 1 knows are the v2 reference: `version`, `formats`, `python`, `conda`, `build`, `sphinx`, `mkdocs`,
  `submodules`, `search`, and `doctype`. A key outside that set is reported with `readthedocs.unknown` rather than
  guessed.
- An added field keeps version 1. Removing a field, or changing what `docsRoot`, `builder`, or a setting's `state`
  means, bumps the version.

The contract types live in `src/contracts/readthedocs.ts` and are type-only. The package entry stays `version` only and
the public subpaths stay `.`, `./contracts`, `./reports`, and `./package.json`.

## Input shape

`readTheDocsConfigurationOf(file, text)` takes the config file's path relative to the source root and its exact text.
The importer reads the first of `.readthedocs.yaml`, `.readthedocs.yml`, and `readthedocs.yaml` that the source holds.

## Output shape

`readTheDocsConfigurationOf` returns a `ReadTheDocsConfigurationResult`: either a configuration, or the positioned
diagnostics that refused it.

| Field | Meaning |
| --- | --- |
| `version` | `1`. |
| `format` | `"mizzen-readthedocs-config"`. |
| `file` | The config path the parser read. |
| `docsRoot` | The folder of `sphinx.configuration`, without a trailing slash; `""` when the file names no Sphinx config. |
| `builder` | `dirhtml` when `sphinx.builder` says so, `html` otherwise. |
| `tools` | Every `build.tools` version as `{ tool, version, line }`, sorted by tool. |
| `settings` | Every key the file names as `{ key, line, state, reason? }`, in line order. |

`settings` names leaves, not containers: `sphinx.configuration` and `sphinx.builder` are entries of their own, and a
container such as `build` or `formats` is one entry at its own line. A setting is `supported` exactly when the import
carries it; it is `unsupported` with a `reason`, because Mizzen runs the build itself and has no host image, extra
format, submodule checkout, search ranking, or doctype.

## What the importer maps

- `sphinx.configuration: docs/conf.py` sets the docs folder to `docs`. Markdown pages under it keep their path;
  static files are copied. A page outside it, such as `README.md`, is reported as unsupported.
- `sphinx.builder: dirhtml` makes the pages answer at folder URLs; the default `html` builder makes them answer at
  `.html` files, so mapped links carry the matching suffix.
- A gettext catalog at `<docsRoot>/locale/<code>/LC_MESSAGES/<page>.po` becomes the translated page `<code>/<page>.md`
  with `lang: <code>` and `translation_key: <page>.md` front matter. Each non-empty `msgstr` replaces its `msgid` in
  the page text; an empty `msgstr` leaves the source text and is reported as an approximate block at its line in the
  catalog. The `<code>` values become the generated config's `languages` list, sorted by code, with `/<code>` prefixes.
- A page written in reStructuredText, or a catalog whose page is not Markdown, is reported as unsupported with its path
  and reason; it is not converted and not counted as carried.

## Diagnostics

Every diagnostic is a stable code, one sentence, and a position in the source file it names.

| Code | Severity | Meaning |
| --- | --- | --- |
| `readthedocs.config-missing` | error | The source holds no Read the Docs configuration file. |
| `readthedocs.yaml` | error | The configuration file is not valid YAML; the position is the parser's. |
| `readthedocs.version` | error | `version` is absent or is not `2`. |
| `readthedocs.docs-root` | error | `sphinx.configuration` is not a relative path inside the source. |
| `readthedocs.unknown` | error | A key is not part of the Read the Docs v2 configuration; review it by hand. |
| `readthedocs.unsupported` | warning | A known setting has no Mizzen equivalent; the item is listed in the accuracy report. |
| `readthedocs.catalog` | warning | A gettext catalog has no Markdown page to translate; the catalog is not imported. |

An error refuses the configuration or leaves one file without a destination; a warning keeps the import and marks the
block approximate. The accuracy report the command already prints therefore lists every unsupported hosting setting.

## Fixtures

`test/fixtures/verified-change/readthedocs-import/` holds a real multilingual Sphinx-shaped source and its expected
results:

| Fixture | Expected |
| --- | --- |
| `source/.readthedocs.yaml` | Locks `version: 2` and Python `3.11`, selects `dirhtml`, and adds `formats` and `submodules`. |
| `source/docs/` | Two Markdown pages, one copied asset, one reStructuredText page that needs a person. |
| `source/docs/locale/` | Persian and German catalogs for the home page, and a Persian catalog with one untranslated message. |
| `expected.json` | The pinned tools, settings and their lines, the two languages, the translated page contents, and the diagnostics. |

`test/readthedocs-config.test.ts` covers the parser: the supported spans, every unsupported setting's line, the version
boundary, and a refused YAML file. `test/import-readthedocs.test.ts` covers the importer: pages, assets, catalogs,
deterministic ordering, and the accuracy report. `test/verified-change/readthedocs-import.test.ts`
(`acc-030-readthedocs-import`) compiles the package and runs the same fixture from the installed artifact, so an absent
or unexecuted case fails the release gate.

## Conformance

A producer conforms when the document it parses from the fixture's config equals `expected.json`, including every
setting's line and state. A consumer conforms when it reads the JSON and agrees on `docsRoot`, `builder`, `tools`, and
`settings` without importing the engine. Conformance is claimed only for the fields the fixture exercises. Registering
this scenario in the release ledger happens with the release epic, which owns `release/scope.json`; this note and the
acceptance test are the ledger evidence until then.
