# Rustdoc reference import

Commit a JSON snapshot alongside the site and opt in to the importer:

```yaml
apiReference:
  format: rustdoc
  source: api/widget-current.json
  baseline: api/widget-previous.json # optional: keep URLs for removed items
  path: /reference/                  # optional: this is the default
```

The snapshot is a JSON object with `version: 1`, `features` (the unique names of the enabled Cargo features, or `[]`), and `rustdoc` (the public rustdoc JSON object, embedded as-is). Mizzen reads rustdoc **format 56** only. Use a pinned toolchain that emits that format, save the output for an explicit target and feature selection, and include the resolved enabled features, including any defaults or features enabled transitively for the documented crate. The feature list is a declaration by the snapshot producer: Mizzen neither runs Cargo/rustdoc nor infers the feature set. Both files must be inside the site; imports do not read Rust sources or fetch external documents.

The importer reads `root`, `target.triple`, `includes_private: false`, `paths`, and `index`. Public local modules, traits, trait aliases, functions, structs, unions, enums, type aliases, constants, statics, and macros with canonical paths produce one reference page each. The identity is `symbol:rustdoc:<kind>:<crate>::<path>` (the crate root uses just the crate name). The page route is the SHA-256 hex digest of the UTF-8 identity, under `apiReference.path` and the site base. Numeric rustdoc IDs are used only to join the maps and resolve intra-doc links within an export. IDs and URLs survive numeric renumbering; a canonical path or kind change is a removal and addition. The index shows the target's enabled feature set and lists entries in stable identity order. Pages show docstrings as literal text and provide a list of links resolved to the generated pages.

This format doesn't reconstruct Rust signatures, impls, trait members without canonical paths, re-export aliases, or external links. Skipped local entries get `rustdoc.unsupported` warnings; a link without a supported local target retains its label with `rustdoc.link`. Warnings and errors point to the relevant key in the snapshot (one-based line and column). Missing or unreadable files point to `1:1`. Bad JSON, duplicate keys, malformed supported items, private exports, and unsupported versions fail the import without generating partial pages. Unused rustdoc fields such as type bodies and target CPU features are not interpreted.

## Preview and compare

`mizzen surface <site> --json` is a read-only preview. The report inventories the imported items in the `api` area and records `{ crate, target, features }` in `source.rustdoc`, with a sorted feature list. To compare snapshots, first save the older report and then run the same command against the newer site with `--baseline`:

```sh
mizzen surface ./site-before --json --out before-surface.json
mizzen surface ./site-after --json --baseline before-surface.json
```

The `comparison.changes` array names removed items using their stable IDs. Both reports must have the same lock. For previewing the actual reference pages, build to a separate directory (`mizzen build <site> --out <preview-dir>`). With `apiReference.baseline` set to an older snapshot from the same crate, target and feature set, the index marks removed entries and their original URLs lead to pages that explain the removal. These entries are not counted as current surface items.

## Release evidence

`release/scope.json` requires `acc-030-rustdoc-reference` through the public CLI. The fixtures in `test/fixtures/verified-change/rustdoc-reference/` model two format-56 exports of `widget` with `alloc` and `fast` enabled. The gate verifies that `symbol:rustdoc:function:widget::io::legacy` is removed in the comparison and listed at its original reference URL. It also records `rustdoc.version` at `invalid.json:5:5` for a format-57 snapshot.
