# Independent Read-only Consumer SDK

Status: version 1, specified for 0.3.0 (`030-consumer-sdk`, #1615, #1617, #1622). This note fixes the public
contract; the reader, verifier, and diff compile into the package as `dist/knowledge/public.js`.

A consumer that has no renderer and no engine state reads a Portable Knowledge Bundle directory, verifies every
byte the manifest names, and compares two verified snapshots. Reading writes nothing, imports no renderer, and
reaches no network; the same directory always gives the same result, whatever the host clock or environment says.

The bundle keeps its own contract ([Portable Knowledge Bundle](knowledge-bundle-spec.md)); this SDK only adds the
directory-level read, the full-byte verify, and the snapshot diff. It does not re-define bundle fields or hashes.

## Version boundary

`CONSUMER_SDK_VERSION` is `1`, exported from `@velella/mizzen/contracts`. Every read and verify result, and every
diff, carries `version: 1`. The bundle it reads stays version 1 and is refused with `knowledge-bundle.version` when
it speaks another version.

A change to what a diff field means, to the field and entry order, or to a diagnostic code bumps the SDK version.
Additive helper functions that keep these shapes and codes keep version 1.

## Public interface

The installed package ships the module; the package entry stays `version` only, the contracts entry stays types and
integer version constants, and the public subpaths stay `.`, `./contracts`, `./reports`, and `./package.json`. A
consumer imports the compiled `dist/knowledge/public.js` file from the installed package, as the acceptance test
does:

```ts
import {
  diffKnowledgeSnapshots,
  readKnowledgeSnapshot,
  verifyKnowledgeSnapshot,
} from "./node_modules/@velella/mizzen/dist/knowledge/public.js";
```

| Export | Signature | Meaning |
| --- | --- | --- |
| `readKnowledgeSnapshot` | `(dir: string) => Promise<KnowledgeSnapshotReadResult>` | Reads `<dir>/knowledge-bundle.json`, parses it, and runs the manifest checks. It does not read entry files. |
| `verifyKnowledgeSnapshot` | `(dir: string) => Promise<KnowledgeSnapshotReadResult>` | Reads the manifest, then every entry it names, and requires each byte length and SHA-256. |
| `diffKnowledgeSnapshots` | `(baseline: PortableKnowledgeBundle, current: PortableKnowledgeBundle) => KnowledgeSnapshotDiff` | Compares two already-verified manifests. |

`readKnowledgeSnapshot` and `verifyKnowledgeSnapshot` return exactly one of:

- a `PortableKnowledgeBundle` and no problems;
- problems and no bundle.

Both are read-only: no path is written, renamed, or deleted, and no entry content is parsed, imported, or run.

## Read and verify

The manifest is read from `knowledge-bundle.json` at the directory root. Entry files are read from the same
directory by the relative path the manifest declares; a manifest path that is absolute, uses backslashes, or
contains `..` is refused by the bundle reader before any file is opened.

`verifyKnowledgeSnapshot` hashes bytes, never evaluates them. A missing entry, a changed byte length, and a changed
SHA-256 each keep the bundle from being returned, so a consumer never uses a partial bundle.

## Diff

`diffKnowledgeSnapshots` compares the two manifests as snapshots and returns:

```ts
interface KnowledgeSnapshotDiff {
  readonly version: 1;
  readonly baseline: string;   // baseline source.snapshot
  readonly current: string;    // current source.snapshot
  readonly identical: boolean; // no field and no entry differs
  readonly fields: readonly KnowledgeSnapshotFieldChange[];  // sorted by path
  readonly entries: readonly KnowledgeSnapshotEntryChange[]; // sorted by path
}

interface KnowledgeSnapshotFieldChange {
  readonly path: string;                  // see the field list below
  readonly change: "added" | "removed" | "changed";
  readonly from?: string;                 // absent for `added`
  readonly to?: string;                   // absent for `removed`
}

interface KnowledgeSnapshotEntryChange {
  readonly path: string;                  // bundle-relative entry path
  readonly change: "added" | "removed" | "changed";
  readonly from?: KnowledgeBundleEntry;   // absent for `added`
  readonly to?: KnowledgeBundleEntry;     // absent for `removed`
}
```

The scalar fields, each compared by value:

| Field | Value |
| --- | --- |
| `source.identity.id` | repository id |
| `source.identity.commit` | pinned commit |
| `source.identity.build` | build hash |
| `source.snapshot` | snapshot id |
| `policy.public` | `"true"` or `"false"` |
| `policy.audiences` | sorted audiences joined with `,`, empty when none |
| `graph.sha256` | graph document hash |
| `evidence.sha256` | evidence document hash |
| `artifacts` | artifact paths joined with `,`, in manifest order |

An entry is `added` when only the current manifest names it, `removed` when only the baseline does, and `changed`
when its media type, visibility, SHA-256, or byte length differs. Entries are compared by path, so the field list
and the entry list keep one order on every platform. `identical` is true exactly when both lists are empty; a
changed entry hash is never reported as identical.

The diff copies entry metadata only. It does not return entry bytes, and it writes nothing.

## Diagnostics

Problems keep the bundle's `{ path, code, message }` shape and JSON Pointer. The SDK adds three directory-level
codes, all at the empty pointer because no manifest position exists:

| Code | When |
| --- | --- |
| `consumer-sdk.missing` | `knowledge-bundle.json` is absent from the directory. |
| `consumer-sdk.unreadable` | the manifest exists but cannot be read. |
| `consumer-sdk.invalid-json` | the manifest text is not JSON. |

Every other refusal keeps the `knowledge-bundle.*` code from the bundle contract, including
`knowledge-bundle.version`, `knowledge-bundle.digest`, `knowledge-bundle.missing-content`, and
`knowledge-bundle.content-mismatch`. A failed read or verify returns no bundle, so a caller cannot mistake a
refusal for an empty snapshot.

## Fixtures

`test/fixtures/verified-change/consumer-sdk/` holds the representative cases:

| Fixture | Expected |
| --- | --- |
| `snapshot-a.json` | A restricted bundle with two entries, one artifact, and two audiences; it reads and verifies offline. |
| `snapshot-b.json` | A public bundle with a new snapshot and commit, changed graph and evidence, one changed page, one added page, and one removed file. |
| `expected.json` | The version-1 diff of the two snapshots: eight field changes and five entry changes, in fixed order. |
| `snapshot-a.canonical.json` | The canonical manifest text for `snapshot-a.json`, so the checked-in bytes can be compared directly. |
| `tampered.json` | `snapshot-a.json` with one changed page byte; verify refuses it with `knowledge-bundle.content-mismatch`. |
| `missing.json` | `snapshot-a.json` without `graph.json`; verify refuses it with `knowledge-bundle.missing-content`. |
| `version-mismatch.json` | `snapshot-a.json` with bundle version 2; read refuses it with `knowledge-bundle.version`. |

`test/consumer-sdk-contract.test.ts` pins the fixtures and the expected diff without calling the SDK.
`test/consumer-sdk.test.ts` covers the reader, verifier, diff, and the missing-manifest and invalid-JSON paths.
`test/verified-change/consumer-sdk.test.ts` (`acc-030-consumer-sdk`) compiles the package and runs the same read,
verify, and diff from a clean project outside the repository, with no engine import and no network.

An absent or unexecuted case fails the release gate: this note and the acceptance test are the ledger evidence
until the case is registered in `release/scope.json` with the release cut.

## Acceptance evidence

`acc-030-consumer-sdk` compiles with `tsc -p tsconfig.build.json` into a temporary folder and imports
`dist/knowledge/public.js` from a clean project outside the repository, with no engine source import and no
network. The observed result:

- both checked-in snapshots verify with no problem and their ids match the fixtures;
- `diffKnowledgeSnapshots` returns exactly `expected.json`: eight field changes and five entry changes in path
  order, and the same report on a second call;
- the tampered page returns `knowledge-bundle.content-mismatch` at `/entries/3/sha256`;
- the missing graph returns `knowledge-bundle.missing-content` at `/entries/2`;
- bundle version 2 returns `knowledge-bundle.version` at `/version`;
- an absent manifest returns `consumer-sdk.missing` and non-JSON text returns `consumer-sdk.invalid-json`, both at
  the empty pointer;
- the directory contents are byte-identical after verify, so the SDK wrote nothing.
