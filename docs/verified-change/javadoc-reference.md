# Javadoc reference import

Commit a pinned Javadoc JSON snapshot alongside the site and opt in to the importer:

```yaml
apiReference:
  format: javadoc
  source: api/javadoc.json
  path: /reference/ # optional: this is the default
```

The snapshot is a JSON object with `version: 1` and `javadoc` (`spec` from `17` to `24`, plus `packages`, `classes`, and `methods` arrays). Mizzen reads only the local file inside the site; imports do not invoke `javadoc`, read Java sources, or fetch external documents.

The importer maps supported packages, classes (`class`, `interface`, `enum`, `record`, `annotation`), methods, common tags (`param`, `return`, `throws`, `exception`, `deprecated`, `since`, `see`, `author`, `version`), and symbol links. Identities preserve signatures and overload parameter lists:

- Package: `symbol:javadoc:package:<package>`
- Type: `symbol:javadoc:<kind>:<package>.<name>`
- Method: `symbol:javadoc:method:<package>.<class>#<method>(<param1>,<param2>,...)`

Each page route is the SHA-256 hex digest of the UTF-8 identity under `apiReference.path` and the site base, so overloaded methods always land at distinct destinations. Entries are sorted in code-point order by canonical identity, producing byte-identical output across runs.

Unsupported kinds and tags emit `javadoc.unsupported` warnings at their source position and are skipped. Broken symbol links emit `javadoc.link` warnings at the link node and retain their label as `(unresolved)` on the generated page. Missing or unreadable files report `javadoc.input` at `1:1`. Bad JSON, duplicate keys, malformed entries, duplicate identities, and unsupported versions fail the import atomically without generating partial pages.

## Preview and release evidence

`mizzen surface <site> --json` is a read-only preview that inventories the imported Javadoc symbols in the `api` area with their signatures, stability, parent links, source positions, and diagnostics.

`release/scope.json` requires `acc-030-javadoc-reference` through the public CLI. The fixtures in `test/fixtures/verified-change/javadoc-reference/` verify distinct overload destinations for `Codec#encode(byte[])` and `Codec#encode(java.lang.String)`, `javadoc.link` reporting for `MissingHelper`, `javadoc.unsupported` for `serialized_form`, and `javadoc.version` at `invalid.json:4:5`.
