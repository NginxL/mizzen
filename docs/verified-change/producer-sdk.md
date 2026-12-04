# Independent Producer SDK

Status: version 1, specified for 0.3.0 (`030-producer-sdk`, #1614, #1616, #1621). This note fixes the public
contract; the assembly, validation, and writing functions compile into the package as
`dist/producer/index.js`, and their types and `PRODUCER_SDK_VERSION` ship from
`@velella/mizzen/contracts`.

A generator that already knows what changed should not have to run the engine pipeline. The producer SDK is
the small surface it calls instead: hand in one pinned source, explicit before and after file hashes, and an
explicit evidence list, and get the canonical bytes of a Verified Change Envelope and a Portable Knowledge
Bundle back. The SDK assembles, validates, and writes; it does not build a site, parse Markdown, render, or
read any producer state.

Every call is local. No clock, network, environment, or file read decides a value, and the same input in a
different order gives the same bytes.

## Version boundary

- `PRODUCER_SDK_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- The SDK writes ChangeEnvelope version 1 and Portable Knowledge Bundle version 1, and delegates their
  validation to the contracts that own them. A future envelope or bundle version is a new SDK version; the
  SDK never guesses a field it does not know.
- An added function is an additive change. Removing a function, or changing what an input field means,
  bumps the SDK version.

## Input shape

`produceChangeEnvelope(input)` takes the producer's view of one change, with no derived value:

| Field | Required | Meaning |
| --- | --- | --- |
| `source.repository` | yes | `{ id, commit, build }`: the stable repository id, the pinned commit, and the SHA-256 build hash. |
| `source.path` | yes | The changed file relative to the repository root, forward slashes, no `..`. |
| `source.span` | no | `{ file, line, column, endLine, endColumn }`, 1-based with an inclusive end. |
| `base` | yes | `{ <path>: <sha256> }`: the file hashes the change started from. |
| `target` | yes | `{ <path>: <sha256> }`: the file hashes the change produces. |
| `scope` | yes | `{ pages, blocks, symbols, records, files }`; all five lists are present and at least one entry is named. |
| `evidence` | yes | `[{ id, ref, snapshot }]`; every `snapshot` is a lowercase SHA-256. The list may be empty. |
| `acceptance` | yes | `[{ id, statement, check, evidence? }]`; at least one check, and every cited id is in `evidence`. |

The SDK wraps `base` and `target` into the envelope's snapshot shape and sets `version` to `1`. It never takes
`id`, `base.id`, or `target.id`: those are derived, so a producer cannot supply a wrong one.

`produceKnowledgeBundle(input)` and `writeKnowledgeBundle(dir, input)` take the bundle contract's own input:
`source.identity`, `source.snapshot`, `policy`, `graph`, `evidence`, and optional `files` and `artifacts`. The
source snapshot and every evidence record are explicit; the SDK derives no observation and invents no
audience.

## Output shape

`produceChangeEnvelope` returns exactly one of:

- `{ envelope, canonical, problems: [] }`: the validated envelope with every derived id filled and every list
  sorted, and its canonical bytes;
- `{ problems }`: every problem the envelope parser found, and no envelope.

`produceKnowledgeBundle` and `writeKnowledgeBundle` return exactly one of:

- `{ bundle, manifest, files, problems: [] }`: the validated manifest, its canonical text, and every byte it
  names, keyed by relative path, the manifest included;
- `{ problems }`: every problem the bundle builder found, and no manifest.

`writeKnowledgeBundle` writes the entry files first and the manifest last, so a partial write never looks
complete.

## Canonical representation

`canonical` is exactly `canonicalChangeEnvelope(envelope)` and `manifest` is exactly
`knowledgeBundleText(bundle)`: the JSON text a producer writes and a consumer hashes.

- Object keys are sorted by code point at every level.
- Lists are sorted by their stable id: evidence by `id`, acceptance by `id`, scope and bundle entries by value
  or path, and each acceptance's `evidence` references by value.
- There is no insignificant whitespace and exactly one trailing LF.
- No timestamp, host name, absolute path, or generated value appears in the document.

Two producers that assemble the same change or bundle in a different order therefore write identical bytes.
The fixture's change input is the Verified Change Envelope contract's own valid case, so the SDK's canonical
bytes are byte-identical to `test/fixtures/verified-change/verified-change-spec/valid.canonical.json`.

## Diagnostics

The SDK adds no problem code. It returns the positioned problems of the contract it delegates to:

| Source | Example path | Example code |
| --- | --- | --- |
| ChangeEnvelope | `/acceptance/0/evidence` | `change-envelope.evidence-unknown` |
| Knowledge Bundle | `/files/0/visibility` | `knowledge-bundle.invalid-policy` |

Every problem carries the JSON Pointer of the offending value, a stable code, and one sentence that says what
to write instead. The SDK reports every problem the chosen validator finds before deciding; it does not stop
at the first one.

## Usage

```js
import { PRODUCER_SDK_VERSION } from "@velella/mizzen/contracts";
// The assembly functions live in the compiled package, not in the contracts entry:
import { produceChangeEnvelope, writeKnowledgeBundle } from "./dist/producer/index.js";
```

A consumer of this release imports the functions from the compiled artifact at `dist/producer/index.js`, the
same way it imports `dist/verified-change/envelope.js` and `dist/knowledge/bundle.js`. The contract types and
`PRODUCER_SDK_VERSION` come from `@velella/mizzen/contracts`.

## Fixtures

`test/fixtures/verified-change/producer-sdk/` holds the representative cases and the result each must give:

| Fixture | Expected |
| --- | --- |
| `valid.json` | `change` gives the id and `change.canonical.json`; `bundle` gives the id, `bundle.canonical.json`, and the entry hashes in `expected.json`. |
| `invalid.json` | `change` is refused with `change-envelope.evidence-unknown`; `bundle` is refused with `knowledge-bundle.invalid-policy`. |
| `expected.json` | The ids, canonical files, entry hashes, artifacts, and problem list for every case. |

`test/producer-sdk-spec.test.ts` checks the fixture against the envelope and bundle contracts directly.
`test/producer-sdk.test.ts` covers the SDK functions, including deterministic ordering and the writer.
`test/verified-change/producer-sdk.test.ts` (`acc-030-producer-sdk`) compiles the package and runs the same
cases from the installed artifact, so an absent or unexecuted case fails the release gate.

## Conformance

A producer conforms when it builds the canonical envelope and bundle from the fixture's explicit snapshots and
evidence and the bytes match, and when the invalid input is refused with the same positioned codes. A
consumer conforms when it verifies the manifest and every referenced hash offline without importing the
engine. Conformance is claimed only for the fields the fixtures exercise. Registering this scenario in the
release ledger happens with the release epic, which owns `release/scope.json`.
