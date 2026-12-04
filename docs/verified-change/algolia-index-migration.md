# Algolia index migration

Version 1, specified for 0.3.0 (#1578, #1725, #1730, #1733). The public command is `mizzen import algolia`.
The JSON types `AlgoliaExport`, `AlgoliaExportRecord`, `AlgoliaMigration`, and `MigratedSearchDocument` ship from
`@velella/mizzen/contracts`. The command uses the same positioned diagnostics and manual-item flags as other imports,
and its documents extend the provider-neutral search index with the source hierarchy.

## Input

Place a regular UTF-8 `algolia.json` in a source directory. Wrap the complete exported record array for one index as:

```json
{
  "version": 1,
  "index": "product-docs",
  "records": [
    {
      "objectID": "install-fa",
      "url": "/fa/install/#node",
      "lang": "fa",
      "hierarchy": { "lvl0": "راهنما", "lvl2": "نصب" },
      "content": "نصب با Node.js",
      "facets": { "platform": ["Linux", "macOS"], "area": "guide" }
    }
  ]
}
```

- `index` is a non-empty stable name; `records` must contain the whole index. Assemble every export page before
  importing. A query result or a single browse page cannot represent deletions accurately. An empty array explicitly
  represents an empty index.
- `objectID` is a unique non-empty string and maps to the document ID, even when the URL changes. `url` is a site-root
  path or absolute HTTP(S) URL. Fragments are preserved; query strings and embedded credentials are refused.
- `title` is a non-empty string when present and otherwise comes from the deepest heading. `hierarchy` holds optional
  `lvl0` through `lvl6` keys with non-empty string or null values. Null and absent levels are omitted; the original
  level numbers are preserved. Each record needs a title or a non-null heading.
- `content` becomes the document text; missing or null content becomes an empty string. `lang` preserves the supplied
  language tag spelling (validated by `Intl.getCanonicalLocales`); without a tag the document uses `und`.
- `facets` is optional. Its keys start with an ASCII letter and can contain ASCII letters, digits, dots, underscores,
  and hyphens. Values are a non-empty string or a list of non-empty strings. Empty lists contribute no facet;
  repeated values contribute once per document. Field names containing `apiKey`, `credential`, `password`, `secret`,
  `token`, or `authorization`, ignoring case and separators, are rejected as facet names.

The command imports public search records. Supply only data meant for publication in the supported fields. It reads no
provider config, account credentials, network, or environment secrets. Unsupported export metadata and record fields
(for example ranking metadata, custom attributes, or an API key at the export root) are omitted with a warning; their
names and values are never printed. To preserve custom facet fields, put them under `facets` in the export.

## Preview, write, and compare

```sh
mizzen import algolia exports/first
mizzen import algolia exports/first --out snapshots/first
mizzen import algolia exports/next --previous snapshots/first/search-migration.json --out snapshots/next
```

Preview prints the artifact JSON to stdout and writes nothing. `--out` writes the same bytes as `search-migration.json`
in a directory outside the source tree. It creates the directory as needed and refuses to overwrite an existing
artifact. The source and the prior artifact are read-only. `--previous` takes a regular file containing an intact
version 1 migration artifact for the same index. It never reads or changes a live index.

The artifact has `version: 1`, `format: "mizzen-algolia-migration"`, and three sections:

| Section | Content |
| --- | --- |
| `search` | The version 1 search index with `audience: []`, a SHA-256 digest of canonical JSON of `documents`, and the current documents sorted by ID. Each document has `id`, `url`, `lang`, `title`, `text`, `hierarchy`, and `facets`, with `block` and `version` set to `null` and `visibility` set to `public`. |
| `facets` | The count of current documents for each facet name and value. Removed documents do not contribute. |
| `manifest` | The source `index`, the `previous` artifact's manifest digest or `null`, sorted `deleted` IDs, and the artifact `digest`. |

The artifact digest is SHA-256 of canonical JSON of the entire artifact with `manifest.digest` omitted. Canonical
JSON sorts keys recursively, retains array order, and has no whitespace between tokens. The written JSON is
indented with two spaces and ends in LF. Repeating a migration with the same effective snapshot and prior lock is
byte-identical, independent of directory names, record order, or the order and duplication of facet values.
Only IDs missing from the complete new snapshot appear under `deleted`; without `--previous` that list is empty.
The locks detect changes to artifacts; they do not prove who produced them.

## Diagnostics and compatibility

Diagnostics go to stderr with a stable ID and a 1-based `file:line:column`. Positions name the offending key, value,
or record; unreadable input and incompatible prior artifacts point to the start of the relevant file. Errors prevent
writing and exit `1`. Unsupported fields warn and normally exit `0`; `--fail-on-manual` makes unresolved warnings
exit `1` before writing, and `--allow algolia.unsupported` records their review. Invalid CLI syntax exits `2`.

| ID | Meaning |
| --- | --- |
| `algolia.source` | Missing or unreadable source snapshot. |
| `algolia.json` | Invalid JSON or duplicate JSON keys. |
| `algolia.version` | Unsupported export version. |
| `algolia.export` | Invalid snapshot envelope. |
| `algolia.record` | Invalid record or supported field. |
| `algolia.duplicate` | An earlier record already uses the same `objectID`. |
| `algolia.unsupported` | Unsupported field omitted. |
| `algolia.previous` | Missing, invalid, modified, or unrelated prior artifact. |
| `algolia.destination` | The output cannot be created separately from the source or already exists. |

A breaking change to the export or artifact shape, ID semantics, or digest rules requires a new version. Unknown
input versions and prior artifact versions are rejected rather than reinterpreted.

## Release evidence

`release/scope.json` requires `acc-030-algolia-index-migration`. The case runs through the candidate tarball's CLI in the
release gate. The checked-in fixture in `test/fixtures/verified-change/algolia-index-migration/` records the full
second artifact and positioned diagnostics in `expected.json`. The second snapshot keeps the Persian hierarchy and
facets, records `retired-en` as deleted, and gives the `Linux` facet a count of two. The invalid snapshot produces a
duplicate-ID diagnostic at `algolia.json:6:19` and writes no artifact. The case also checks read-only preview,
reordered input, the prior digest, and refusal to replace an artifact.
