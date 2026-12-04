# Portable Knowledge Bundle

Status: version 1, specified for 0.3.0 (`030-knowledge-bundle-spec`, #1534, #1589, #1594, #1596). This note fixes
the public contract; the writer and verifier compile into the package as `dist/knowledge/bundle.js`.

A bundle is the one file a consumer checks before reading any knowledge a project published. It binds the stable
source snapshot, the graph, the evidence document, the visibility policy, content hashes, and artifact references.
The graph and evidence keep their own versioned contracts — the ChangeEnvelope is one valid graph-side input, the
Source Identity report is the source side, and the Evidence Vocabulary report is the evidence side — so this bundle
defines where those documents live and what they hash to, not a second copy of their shapes.

A bundle is plain JSON plus the files it names. Producing or verifying one needs no engine pipeline, no network, no
clock, and no hidden producer state.

## Version boundary

- `version` is `1`, the only version this release writes and reads. Any other value is refused with
  `knowledge-bundle.version`.
- Version 1 owns the field names and the three fixed paths `knowledge-bundle.json`, `graph.json`, and
  `evidence.json`. An unknown field is refused with `knowledge-bundle.unknown-key`.
- `id` is derived, never authored. A supplied id that differs from the derived one is refused with
  `knowledge-bundle.digest`.
- Additive fields keep version 1; a change to what a field means, to the source grammar, or to the visibility rule
  bumps it.

## Input shape

`buildPortableKnowledgeBundle(value)` and `writePortableKnowledgeBundle(dir, value)` accept:

| Field | Required | Meaning |
| --- | --- | --- |
| `source.identity` | yes | `{ id, commit, build }`: the stable repository id, the pinned commit, and the SHA-256 build hash. |
| `source.snapshot` | yes | The snapshot id every entry was produced from. |
| `policy.public` | yes | `true` when every reader may use the bundle. |
| `policy.audiences` | yes | The audiences an authorized reader must hold; empty exactly when `public` is true. |
| `graph` | yes | Any JSON object defined by the graph contract; its canonical JSON is written as `graph.json`. |
| `evidence` | yes | Any JSON object defined by the evidence contract; its canonical JSON is written as `evidence.json`. |
| `files` | no | `[{ path, mediaType, visibility, content }]`; a string is written as UTF-8. |
| `artifacts` | no | Entry paths the bundle references as build outputs. |

A path is relative, uses forward slashes, and has no `..` segment. `knowledge-bundle.json`, `graph.json`, and
`evidence.json` are written by the bundle itself and cannot be supplied as files. A file path is unique.

`mediaType` is one of `application/json`, `application/pdf`, `image/png`, `image/svg+xml`, `text/html`,
`text/markdown`, or `text/plain`. No executable type is in the set.

`visibility` is `public` or `restricted`. A public bundle cannot carry a restricted entry; private data is omitted,
never redacted in place.

## Output shape

The builder returns exactly one of:

- a `PortableKnowledgeBundle` manifest plus a `Map` of every file, including `knowledge-bundle.json`, keyed by relative
  path;
- a list of `{ path, code, message }` problems, and neither a manifest nor files.

The manifest carries `entries`, each `{ path, mediaType, visibility, sha256, bytes }`, sorted by path. Graph, evidence,
and every artifact are `{ path, sha256 }` references into `entries`.

## Canonical representation

`knowledgeBundleText(bundle)` is the text a producer writes and a consumer hashes:

- object keys sorted by code point at every level;
- `entries` and `artifacts` sorted by path, `policy.audiences` sorted by value;
- no insignificant whitespace, no trailing spaces, exactly one trailing LF;
- no timestamps, no host names, no paths outside the bundle.

The same input therefore gives byte-identical files whatever order its arrays arrived in. `id` is the SHA-256 of the
canonical manifest without `id`.

## Verification

`readPortableKnowledgeBundle(value)` checks the version, every key, every shape, reference resolution, policy,
ordering, and the manifest digest. It reads no file content.

`verifyPortableKnowledgeBundle(value, files)` runs that check and then, for every entry, looks up the file by path,
requires its byte length, and requires its SHA-256. Content is hashed as bytes and is never parsed, imported, or
executed. A bundle that fails any check is refused whole and no manifest is returned, so a consumer never uses a
partial bundle.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, and one sentence that says what to write instead.

| Code | When |
| --- | --- |
| `knowledge-bundle.type` | A required value has the wrong JSON type. |
| `knowledge-bundle.version` | `version` is not 1. |
| `knowledge-bundle.unknown-key` | The document carries a field version 1 does not name. |
| `knowledge-bundle.invalid-source` | A repository id, commit, build hash, or snapshot is malformed. |
| `knowledge-bundle.invalid-policy` | The policy is inconsistent, an audience is empty or repeated, a public bundle carries a restricted entry or audiences, or a private bundle names no audience. |
| `knowledge-bundle.invalid-path` | A file, entry, or reference path is absolute, uses backslashes, escapes with `..`, or reuses a reserved name. |
| `knowledge-bundle.duplicate-path` | A file, entry, or artifact path is listed twice. |
| `knowledge-bundle.invalid-media-type` | A media type is not in the fixed set, including an executable one. |
| `knowledge-bundle.invalid-visibility` | A visibility is not `public` or `restricted`. |
| `knowledge-bundle.invalid-content` | A file's content is neither a string nor a byte array. |
| `knowledge-bundle.invalid-entry` | A digest or byte length is malformed. |
| `knowledge-bundle.invalid-ref` | Graph, evidence, or an artifact names no entry, names the wrong fixed path, or hashes to another value. |
| `knowledge-bundle.unsorted` | An entry or artifact list is not sorted by path, so the manifest would have two byte forms. |
| `knowledge-bundle.digest` | `id` differs from the SHA-256 of the manifest body. |
| `knowledge-bundle.missing-content` | A manifest names a file the verifier did not receive. |
| `knowledge-bundle.content-mismatch` | A file's byte length or SHA-256 differs from the manifest. |

The reader reports every problem it finds before deciding; shape problems stop the digest check, because a digest
over a malformed body proves nothing.

## Fixtures

`test/fixtures/verified-change/knowledge-bundle-spec/` holds the representative cases:

| Fixture | Expected |
| --- | --- |
| `valid.json` | Builds to `valid.canonical.json` with the id and entry hashes in `expected.json`. |
| `invalid-input.json` | Refused with an escaping path, a duplicate path, an executable media type, and a restricted file in a public bundle. |
| `invalid-executable.json` | A manifest with an executable entry is refused at that entry. |
| `invalid-missing-graph.json` | A manifest whose graph reference names no entry is refused at `/graph`. |

`test/knowledge-bundle-spec.test.ts` checks the contract and fixtures directly. `test/knowledge-bundle.test.ts`
covers the writer and verifier, including a tampered byte. `test/verified-change/knowledge-bundle-spec.test.ts`
(`acc-030-knowledge-bundle-spec`) compiles the package and runs the same write and offline verify from the installed
artifact.

## Conformance

A producer conforms when an independent implementation assembles the same bundle and the canonical bytes match. A
consumer conforms when it verifies the manifest and every referenced hash offline with no engine import, refuses a
tampered byte, and never executes bundle content. Conformance is claimed only for the fields the fixtures exercise.
