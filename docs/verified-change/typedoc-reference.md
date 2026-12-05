# TypeDoc reference import

Commit a pinned TypeDoc JSON snapshot alongside the site and opt in to the importer:

```yaml
apiReference:
  format: typedoc
  source: api/typedoc.json
  baseline: api/typedoc-previous.json # optional: keep URLs for removed signatures or symbols
  path: /reference/                   # optional: this is the default
```

The snapshot is a JSON object with `version: 1` and `typedoc` (a TypeDoc JSON reflection tree with `schemaVersion: "2.0"`, `name`, `kind: 1`, and `children`). Mizzen reads only local files inside the site; imports do not invoke `typedoc`, read TypeScript sources, or fetch external documents.

The importer walks exported modules, namespaces, classes, interfaces, enums, enum members, type aliases, functions, variables, constructors, methods, properties, and accessors. It preserves signatures, inheritance (`extendedTypes`, `implementedTypes`), source spans (`sources`), deprecation tags, and symbol links:

- Module / Namespace: `symbol:typedoc:module:<fqn>`
- Type / Value / Member: `symbol:typedoc:<kind>:<fqn>`
- Callable (`function`, `method`, `constructor`): `symbol:typedoc:<kind>:<fqn>(<param1>,<param2>,...)`

Each page route is the SHA-256 hex digest of the UTF-8 identity under `apiReference.path` and the site base, so overloaded or changed signatures map to distinct destinations. Entries are sorted in code-point order by canonical identity, producing byte-identical output across runs.

Unsupported reflection kinds emit `typedoc.unsupported` warnings at their source position and are skipped. Broken symbol references in inheritance lists, signatures, or `@see`/`{@link ...}` comments emit `typedoc.link` warnings and retain their label as `(unresolved)` on the generated page. Missing or unreadable files report `typedoc.input` at `1:1`. Bad JSON, duplicate keys, malformed entries, duplicate identities, and unsupported versions fail the import atomically without generating partial pages.

## Preview and compare

`mizzen surface <site> --json` is a read-only preview that inventories the imported TypeDoc symbols in the `api` area with their signatures, stability, parent links, source positions, and diagnostics. Comparing a newer snapshot against an earlier surface report with `--baseline` surfaces removed and added signature identities; setting `apiReference.baseline` preserves removed reference URLs on build.

## Release evidence

`release/scope.json` requires `acc-030-typedoc-reference` through the public CLI. The fixtures in `test/fixtures/verified-change/typedoc-reference/` verify tracing a signature change on `codec.encode` from `before.json` to `after.json` (diff and source span `src/codec.ts:12:2`), `typedoc.unsupported` for a `Reference` reflection, `typedoc.link` for `MissingHelper`, and `typedoc.version` at `invalid.json:4:5`.
