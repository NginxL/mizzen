# Astro Content Collections Import

Status: version 1, specified for 0.3.0 (`030-astro-collections-import`, #1689, #1693, #1697). This note fixes the
public contract; the reader compiles into the package as `dist/import/astro/collections.js`, the importer as
`dist/import/astro/index.js`, and the types ship from `@velella/mizzen/contracts` with
`ASTRO_COLLECTIONS_VERSION`.

An Astro site keeps its structured content in collections: `src/content/config.ts` (or `src/content.config.ts`)
declares each collection and its schema, and `src/content/<collection>/` holds one Markdown or data entry per record.
An entry's front matter or data file is validated against that schema, a `reference("other")` field names another
collection's record, and `draft: true` marks an unpublished entry. The import reads that source as data, maps each
record into Mizzen content or data, checks the subset of the schema it can read, and reports every construct, record,
and reference it cannot carry at its line.

Reading is local and deterministic: file text in, one document out. No clock, network, environment, or file-system
decision is involved, and records are ordered by their source path, so the same folder gives the same document in any
run.

## Version boundary

- `ASTRO_COLLECTIONS_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 reads the default layout: a config file at `src/content/config.ts`, `src/content/config.js`, or
  `src/content.config.ts`, and entries under `src/content/<collection>/`. A custom `srcDir` is not followed.
- The schema subset version 1 reads is `z.object({…})` with `z.string()`, `z.number()`, `z.boolean()`, `z.date()`,
  `z.coerce.date()`, `reference("collection")`, and `.optional()`. Any other construct is reported with its line and
  kept unvalidated; it is never guessed.
- A `loader: glob(…)` / `loader: file(…)` collection is read from the same `src/content/<collection>/` folder and
  reported, because version 1 does not evaluate a loader. A `src/content.config.ts` that declares collections with
  loaders still imports the entries in those folders.
- An added field keeps version 1. Removing a field, or changing what `contentRoot`, a record's `id`, a field's `type`,
  or a diagnostic's position means, bumps the version.

The contract types live in `src/contracts/astro.ts` and are type-only. The package entry stays `version` only and the
public subpaths stay `.`, `./contracts`, `./reports`, and `./package.json`.

## Input shape

`readAstroCollectionsOf(files)` takes every file the reader should see, each as `{ path, text }` with the path relative
to the source root. The importer passes the config file and every file under `src/content/`; files outside that folder
are classified by the importer and never by the reader.

## Output shape

`readAstroCollectionsOf` returns an `AstroCollectionsResult`: either a site, or the positioned diagnostics that refused
the source.

| Field | Meaning |
| --- | --- |
| `version` | `1`. |
| `format` | `"mizzen-astro-collections"`. |
| `contentRoot` | `"src/content"`, the folder version 1 reads. |
| `collections` | Every declared collection, in config order, with its fields and the line that declares each. |
| `records` | Every record, collection by collection, then in code-point order of its source path. |

Each record is `{ collection, id, source, line, draft, fields, references }`. `id` is the entry path under the
collection folder without an extension, so `blog/2026/hello.md` is id `2026/hello`. `line` is the line the record starts
on: `2` for a Markdown entry's front matter and `1` for a data file. `draft` is true exactly when the fields write
`draft: true`. Each `references` entry is `{ field, collection, id, line }`, naming the target collection and the id the
field holds.

A field is `{ name, type, required, collection?, line, reason? }`. `type` is absent exactly when the construct is
outside the subset, and `reason` says why it is not checked. `required` is false for an `.optional()` field and for
every unreadable one, so an unread construct never fails a record.

## What the importer maps

- A Markdown entry under `src/content/<collection>/` becomes a page at `<collection>/<entry>.md`, keeping its front
  matter. An `.mdx` entry keeps its text with a warning that its components need a person.
- `draft: true` becomes `published: false`, and the `draft` key is removed so the page is not published by Mizzen.
- A data collection's JSON and YAML entries are merged into one `_data/<collection>.yml`, sorted by id, with the file
  name as the `id` field, and declared under `collections:` in `mizzen.yml` with `source` and `id: id`.
- Static files under `src/content/` are copied at their collection-relative path, so a page's relative image keeps
  working.
- Every file outside `src/content/` is reported as unsupported; the Astro config is not run.

## Diagnostics

Every diagnostic is a stable code, one sentence, and a position in the source file it names.

| Code | Severity | Meaning |
| --- | --- | --- |
| `astro.config-missing` | error | No `src/content/config.ts`, `src/content/config.js`, or `src/content.config.ts`. |
| `astro.collections-missing` | error | The config exports no `collections` object. |
| `astro.config-unsupported` | warning | The collections object spreads an entry, or a collection value is not an inline or declared `defineCollection`. Its entries are read without a schema. |
| `astro.loader` | warning | The collection declares a `loader`; version 1 reads the folder layout instead. |
| `astro.schema-unsupported` | warning | The schema is not an inline `z.object`, a field spreads an entry, or a field's construct is outside the subset. The field is kept and not validated. |
| `astro.collection-undeclared` | warning | A folder under `src/content/` is not a key in `collections`; its entries are not read. |
| `astro.entry` | error | A data file is not valid JSON or YAML, or holds something other than one record mapping. |
| `astro.record` | error | A record violates its schema: a required field is absent, or a field holds the wrong type. The position is the field's line, or the record's line for a missing field. |
| `astro.record-duplicate` | error | Two entries under one collection give the same id. |
| `astro.reference` | error | A reference names a record that does not exist, or a collection the config does not declare. |
| `astro.mdx` | warning | An `.mdx` entry is copied as Markdown; its JSX components need a person. |

An error refuses the generated project, while a warning keeps the import and marks the block approximate. The accuracy,
coverage, and manual-item sections the command already prints therefore list every construct a person must review.

## Fixtures

`test/fixtures/verified-change/astro-collections-import/` holds an Astro content collections source and its expected
results:

| Fixture | Expected |
| --- | --- |
| `source/src/content/config.ts` | Two collections declared through variables, a `reference("authors")`, an optional field, a `z.coerce.date()`, and an unsupported `z.enum`. |
| `source/src/content/blog/` | A valid entry, a `draft: true` entry, a record with a date written as text and a missing reference, a record with no required title, and one copied SVG. |
| `source/src/content/authors/` | A JSON and a YAML data record that merge into `_data/authors.yml`, plus a non-object file that is refused at its line. |
| `source/src/content/notes/` | A folder the config does not declare, reported at its first entry. |
| `expected.json` | The pinned collections, records, drafts, references, positioned diagnostics, page text, config, copied assets, merged data file, and unsupported files. |

`test/astro-collections-site.test.ts` covers the reader: the fixture, deterministic order, a refused config, an inline
collection, a spread entry, a loader, an unsupported chain, an undeclared reference, and a repeated id.
`test/import-astro.test.ts` covers the importer: pages, drafts, assets, the merged data file, the generated config, and
the refused source (`acc-030-astro-collections-import` compiles the package and runs the same fixture from the
installed artifact in `test/verified-change/astro-collections-import.test.ts`, so an absent or unexecuted case fails
the release gate).

## Conformance

A producer conforms when the site it reads from the fixture equals `expected.json`, including every record's
`references`, `draft`, and every diagnostic's line. A consumer conforms when it reads the JSON and agrees on
`collections` and `records` without importing the engine. Conformance is claimed only for the fields the fixture
exercises. Registering this scenario in the release ledger happens with the release epic, which owns
`release/scope.json`; this note and the acceptance test are the ledger evidence until then.
