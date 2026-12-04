# Verified Change Envelope

Status: version 1, specified for 0.3.0 (`030-verified-change-spec`, #1581). This note fixes the public
contract; the schema ships at `schema/change-envelope.schema.json` and the parser compiles into the
package as `dist/verified-change/envelope.js`.

A change is only portable when everything needed to check it travels with it: where it came from, the
snapshot it started from, the snapshot it produces, the scope it may touch, the evidence it cites, and
the checks that prove it. The ChangeEnvelope is that document. It reuses the edit-transaction scope and
snapshot shapes, so a transaction and an envelope describe the same change without a second vocabulary.

An envelope is plain JSON. Producing or reading one needs no engine pipeline, no network, no clock, and
no hidden producer state.

## Version boundary

- `version` is `1`, the only version this release parses. Any other value is refused with
  `change-envelope.version`.
- Version 1 owns the field names below. An added field is a new version or an additive version bump;
  a reader must never accept an unknown field (`change-envelope.unknown-key`).
- `id` is derived, never authored. A supplied id that differs from the derived one is refused with
  `change-envelope.id`.
- A later version may add fields, but it may not change the meaning of `base`, `target`, or `scope`
  without a major version.

## Input shape

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `id` | no | Lowercase SHA-256 of the canonical envelope without `id`. Omit it and let the parser fill it. |
| `source.repository` | yes | `{ id, commit, build }`: the stable repository id, the pinned commit (7 to 64 lowercase hex), and the SHA-256 build hash. |
| `source.path` | yes | The changed file relative to the repository root, forward slashes, no `..`. |
| `source.span` | no | `{ file, line, column, endLine, endColumn }`, 1-based with an inclusive end. |
| `base` | yes | `{ files, id? }`: the SHA-256 of every file the change started from. At least one file. |
| `target` | yes | `{ files, id? }`: the SHA-256 of every file after the change. At least one file. |
| `scope` | yes | `{ pages, blocks, symbols, records, files }`; all five lists are present, and the change must name at least one entry. |
| `evidence` | yes | `[{ id, ref, snapshot }]`; every `snapshot` is a lowercase SHA-256. The list may be empty. |
| `acceptance` | yes | `[{ id, statement, check, evidence? }]`; at least one check. `evidence` names ids from `evidence`. |

`base` and `target` carry the same `files` map as an edit transaction, so a transaction's `snapshot`
and an envelope's `base` are the same value. `scope` is the edit-transaction scope: pages, blocks,
symbols, records, and files, each a list of trimmed strings.

## Output shape

The parser returns exactly one of:

- a validated `ChangeEnvelope`: every derived id filled, every list sorted, the trimmed strings used in
  place of their padded input;
- a list of `{ path, code, message }` problems, in document order.

`base.id` and `target.id` are the SHA-256 of `{"files":{…}}` with file paths sorted by code point.
`id` is the SHA-256 of the canonical envelope without `id`. An id is never guessed from a clock, a
random value, or producer state, so the same change always gives the same id.

## Canonical representation

The canonical bytes are the JSON text a producer writes and a consumer hashes:

- object keys sorted by code point at every level (UTF-16 code-unit order, as JavaScript sorts strings);
- arrays sorted by their stable id: `evidence` by `id`, `acceptance` by `id`, every scope list by value,
  and an acceptance's `evidence` by value;
- no insignificant whitespace, no trailing spaces, exactly one trailing LF;
- no timestamps, no host names, no paths outside the document.

Two producers that assemble the same change in a different order therefore produce byte-identical
output. `canonicalChangeEnvelope(envelope)` returns those bytes.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code that is never reused for another
meaning, and one sentence that says what to write instead.

| Code | When |
| --- | --- |
| `change-envelope.missing-base` | `base` is absent. A change without a base cannot be verified. |
| `change-envelope.missing-target` | `target` is absent. |
| `change-envelope.missing` | Another required field is absent. |
| `change-envelope.unknown-key` | The document carries a field version 1 does not name. |
| `change-envelope.type` | A field has the wrong JSON type. |
| `change-envelope.version` | `version` is not 1. |
| `change-envelope.format` | A digest or commit id is not lowercase hex of the right length. |
| `change-envelope.range` | A span line or column is below 1. |
| `change-envelope.empty` | A required list, object, or string is empty. |
| `change-envelope.invalid-source` | `source.path` is absolute, uses backslashes, or escapes with `..`. |
| `change-envelope.invalid-snapshot` | A snapshot file path is absolute, uses backslashes, or escapes with `..`. |
| `change-envelope.snapshot-id` | A supplied `base.id` or `target.id` differs from the derived id. |
| `change-envelope.invalid-scope` | A scope entry is empty, repeated, or a file path that escapes the root, or the whole scope is empty. |
| `change-envelope.invalid-evidence` | An evidence id or ref is empty. |
| `change-envelope.invalid-acceptance` | An acceptance id, statement, or check is empty. |
| `change-envelope.duplicate-id` | Two evidence or acceptance entries share an id. |
| `change-envelope.evidence-unknown` | An acceptance check cites an evidence id the envelope does not carry. |
| `change-envelope.id` | A supplied `id` differs from the derived id. |

The parser reports every problem it finds before deciding; it does not stop at the first one.

## Fixtures

`test/fixtures/verified-change/verified-change-spec/` holds the representative cases and the result each
must give:

| Fixture | Expected |
| --- | --- |
| `valid.json` | Parses to the bytes in `valid.canonical.json`, with the id in `expected.json`. |
| `missing-base.json` | Refused with `change-envelope.missing-base` at `/base`. |
| `invalid-scope.json` | Refused with `change-envelope.invalid-scope` at the empty page and the escaping file. |
| `expected.json` | The id, canonical file, and problem list for every case. |

`test/verified-change/verified-change-spec.test.ts` (`acc-030-verified-change-spec`) runs those cases
through the compiled package and the packaged schema; `test/verified-change/envelope.test.ts` covers the
contract directly.

## Conformance

A producer conforms when an independent implementation builds the same envelope and the canonical bytes
match, and when the packaged schema accepts the valid fixture and rejects the missing-base and
invalid-scope fixtures. The release gate runs the same case from the installed tarball. Conformance is
claimed only for the fields the fixtures exercise.
