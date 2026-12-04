# Nextra Import

Status: version 1, specified for 0.3.0 (`030-nextra-import`, #1680, #1685, #1687). This note fixes the public
contract; the reader compiles into the package as `dist/import/nextra/site.js`, the importer as
`dist/import/nextra/index.js`, and the types ship from `@velella/mizzen/contracts` with `NEXTRA_IMPORT_VERSION`.

Nextra builds docs from a Next.js site: Markdown and MDX pages under `pages/`, one `_meta.json` per folder that orders
its children and gives them titles, and MDX components such as `Callout`, `Tabs`, or the site's own. The import reads
the pages and meta files as data, maps each title and order to a generated navigation, maps each page to a destination
URL, and reports every component, expression, and `_meta` key it cannot carry with its line.

Reading is local and deterministic: page text and `_meta.json` text in, one document out. No clock, network,
environment, or file system decision is involved, and unlisted children fall back to code-point order, so the same
source gives the same document in any run.

## Version boundary

- `NEXTRA_IMPORT_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 reads the Pages Router layout: `pages/` holds the content, each folder may hold a `_meta.json`, and pages
  are `.md` or `.mdx`. An app-router `app/` plus `content/` project is not guessed; its files are reported as
  unsupported.
- A `_meta.js`, `_meta.ts`, `_meta.mjs`, or `_meta.cjs` is not executed or parsed; it is reported as unsupported.
- `_meta.json` values are a title string or a mapping with `title`. Any other mapping key is reported, not dropped.
- An added field keeps version 1. Removing a field, or changing what `sourceUrl`, `url`, `title`, or a component's
  `state` means, bumps the version.

The contract types live in `src/contracts/nextra.ts` and are type-only. The package entry stays `version` only and the
public subpaths stay `.`, `./contracts`, `./reports`, and `./package.json`.

## Input shape

`readNextraSiteOf(files)` takes every file the reader should see, each as `{ path, text }` with the path relative to the
source root. The importer passes every `.md`, `.mdx`, and `_meta.json` under `pages/`; files outside `pages/` are
ignored by the reader and classified by the importer.

## Output shape

`readNextraSiteOf` returns a `NextraSiteResult`: either a site, or the positioned diagnostics that refused the source.

| Field | Meaning |
| --- | --- |
| `version` | `1`. |
| `format` | `"mizzen-nextra-site"`. |
| `pagesRoot` | `"pages"`, the folder version 1 reads. |
| `navigation` | Every page, depth first, in `_meta` order with its source and destination URL. |
| `folders` | Every folder that holds a page, with the title its parent `_meta.json` gives it. |
| `components` | Every component the pages write, with its line, its state, and the reason it needs a person. |

Each `navigation` entry is `{ source, sourceUrl, destination, url, title }`: `/guide/install` is what Nextra answers at,
`/guide/install/` is the generated pretty URL, and a folder's `index` page answers at the folder's own URL. The two
lists are the comparison the epic asks for: the order of `sourceUrl` and the order of `url` are one list, so a reversal
or a dropped page is visible without rebuilding the site.

A component's `state` is `converted` when a common Nextra component became a Markdown directive, `common` when it is a
known Nextra component with no directive and stays as written, and `custom` when the site defines it itself.

## What the importer maps

- Each page keeps its path under `pages/` with a `.md` extension and its front matter.
- A standalone `<Callout type="…" title="…">…</Callout>` becomes `:::note`, `:::warning`, or `:::danger` with an
  optional `[title]`. `type="info"` and the default become `:::note`; `type="error"` becomes `:::danger`.
- Theme imports such as `import { Tabs } from "nextra/components"` are removed, because the rendering engine has no
  module to resolve them against.
- `_meta.json` order and titles become `_data/navigation.yml`; a folder's `index` page becomes the folder link, and a
  named folder without an index keeps its `_meta` title.
- Static files beside pages are copied at the same path; `public/` is copied at the site root, as Next.js serves it.
- The generated `mizzen.yml` says the site was imported.

## Diagnostics

Every diagnostic is a stable code, one sentence, and a position in the source file it names.

| Code | Severity | Meaning |
| --- | --- | --- |
| `nextra.pages-missing` | error | The source holds no Markdown page under `pages/`. |
| `nextra.meta` | error | A `_meta.json` is not valid JSON or is not a JSON object; its folder keeps code-point order. |
| `nextra.meta-key` | warning | A meta entry uses a key with no Mizzen equivalent, such as `display` or `href`. |
| `nextra.meta-missing` | warning | A meta entry names no page or folder in its folder. |
| `nextra.component` | warning | A component stays as written: a common Nextra component without a directive, an inline or self-closing `Callout`, or a custom component. |
| `nextra.expression` | warning | An MDX `{…}` expression stays as written. |
| `nextra.export` | warning | An ESM export stays as written; its metadata belongs in front matter. |

An error refuses the reader or leaves one file without a destination; a warning keeps the import and marks the block
approximate. The accuracy report the command already prints therefore lists every component a person must replace.

## Fixtures

`test/fixtures/verified-change/nextra-import/` holds a Nextra Pages Router source and its expected results:

| Fixture | Expected |
| --- | --- |
| `source/pages/_meta.json` | Orders `index`, `guide`, `reference` and titles them. |
| `source/pages/` | A converted `Callout`, a custom `Hero`, common `Tabs`/`Tab`/`Steps`, an MDX expression, and an import. |
| `source/pages/*/_meta.json` | A nested order, an unsupported `display`, an `href`, and a key that names no page. |
| `source/public/` | One copied asset; a page-adjacent `diagram.png` is copied too. |
| `expected.json` | The pinned navigation order, both URL lists, folders, components, diagnostics, page text, and assets. |

`test/nextra-site.test.ts` covers the reader: `_meta` order and fallback, URLs, component states, positioned
diagnostics, a refused meta file, and determinism. `test/import-nextra.test.ts` covers the importer: pages, assets,
navigation, accuracy, and the refused source. `test/verified-change/nextra-import.test.ts`
(`acc-030-nextra-import`) compiles the package and runs the same fixture from the installed artifact, so an absent or
unexecuted case fails the release gate.

## Conformance

A producer conforms when the site it reads from the fixture equals `expected.json`, including every navigation URL and
every component's line and state. A consumer conforms when it reads the JSON and agrees on `navigation`, `folders`, and
`components` without importing the engine. Conformance is claimed only for the fields the fixture exercises.
Registering this scenario in the release ledger happens with the release epic, which owns `release/scope.json`; this
note and the acceptance test are the ledger evidence until then.
