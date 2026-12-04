# Public Stability and Migration

Status: version 1, specified for 0.3.0 (`030-stability-contract`, #1619, #1624, #1627). This note fixes the public
contract; the reader, migration, and compatibility check compile into the package as `dist/stability/index.js`.

A release promises a public surface: CLI commands, checked-in schemas, and SDK exports. The stability contract is one
versioned snapshot of that surface, one documented migration from the earlier snapshot version, and one check that
answers a single question: does a candidate release break a promise nobody announced?

The check is deterministic and offline. It reads JSON, writes nothing, and names the snapshot position of every
piece of evidence it reports, so the same two documents always give the same report.

## Version boundary

`STABILITY_CONTRACT_VERSION` is `1`, exported from `@velella/mizzen/contracts`. Every parsed snapshot, every migration
result, and every compatibility report carries `version: 1`.

- Additive snapshot fields and new helper functions keep version 1.
- A change to what a change kind means, to the report order, or to a diagnostic code bumps the contract version.
- The snapshot version is separate from the package version: the package version is a semver string on the
  snapshot, and the contract version says how to read the document.

The contract types live in `src/contracts/stability.ts` and are type-only. The implementation lives in
`src/stability/index.ts`, so the package entry stays `version` only and the public subpaths stay `.`, `./contracts`,
`./reports`, and `./package.json`. A consumer imports the compiled module from the installed package, as the
acceptance test does:

```ts
import {
  checkStabilityCompatibility,
  migrateStabilitySnapshot,
  parseStabilitySnapshot,
} from "./node_modules/@velella/mizzen/dist/stability/index.js";
```

## Snapshot

```ts
interface StabilitySnapshot {
  readonly version: 1;
  readonly package: string;                 // the release whose surface this is, e.g. "0.3.0"
  readonly entries: readonly StabilityEntry[];
}

interface StabilityEntry {
  readonly surface: "cli" | "schema" | "sdk";
  readonly id: string;                      // command, schema name, or SDK export
  readonly state: "active" | "deprecated";
  readonly replacement?: string;            // what a deprecated entry becomes
  readonly removeIn?: string;               // the first release that may remove it
}
```

An entry is identified by `surface` and `id` together. `entries` keeps the order the author wrote; the check sorts
only its own report. Two entries with the same identity are refused, so one entry never silently overwrites another.

`parseStabilitySnapshot` returns either a snapshot with no problems or problems and no snapshot. It never returns a
partially valid snapshot.

## Semver and deprecation policy

The same policy covers CLI, schema, and SDK surfaces:

| Candidate change | Verdict |
| --- | --- |
| add an entry | compatible in any release |
| mark an active entry `deprecated` | compatible in a minor release; the mark is the announcement |
| remove an `active` entry | breaking and unannounced: refused |
| remove a `deprecated` entry without `replacement` | breaking and unannounced: refused |
| remove a `deprecated` entry before its `removeIn` | breaking and early: refused |
| remove a `deprecated` entry with a `replacement` at or after `removeIn` | breaking but announced: allowed |

The compatibility window is explicit rather than implied by a release count: a deprecated entry names the first
release that may remove it. A candidate removes the entry only when its `package` version is greater than or equal
to that `removeIn`, compared as numeric major, minor, and patch. Deprecating an entry with `replacement` keeps the
window open; removing it earlier is the failure the check exists to catch.

A breaking change is never hidden behind an add. A candidate that removes an active entry fails even when it also
adds a replacement, because the baseline did not announce the removal.

## Migration from version 0

Version 0 stored no state and no per-entry fields: it was one release and a flat list of `surface:id` strings.

```json
{
  "version": 0,
  "package": "0.2.8",
  "surface": ["cli:conformance", "sdk:readKnowledgeSnapshot"]
}
```

`migrateStabilitySnapshot` reads that document and returns the version-1 snapshot: the same `package`, one entry per
string in the same order, split at the first colon, and every entry `active`. The migration writes nothing and keeps
input order. It is idempotent: a version-1 snapshot passes through the same parser unchanged, so a consumer may
migrate on every run.

A malformed version-0 string, a duplicate identity, a missing field, or a version other than 0 and 1 returns
positioned problems and no snapshot. Migration never guesses an entry's state.

`test/fixtures/verified-change/stability-contract/previous-0.2.8.json` is the earlier fixture;
`migrated-0.2.8.json` is the expected result.

## Report

```ts
interface StabilityReport {
  readonly version: 1;
  readonly baseline: string;                       // baseline package version
  readonly candidate: string;                      // candidate package version
  readonly passed: boolean;                        // no problem
  readonly changes: readonly StabilityChange[];    // sorted by surface, id, then kind
  readonly problems: readonly StabilityProblem[];  // in baseline order
}

interface StabilityChange {
  readonly surface: string;
  readonly id: string;
  readonly change: "added" | "removed" | "deprecated";
  readonly breaking: boolean;
  readonly announced: boolean;
  readonly path: string;                           // `/entries/<i>` in the snapshot that holds the entry
  readonly replacement?: string;                   // copied from a removed entry, when it names one
}

interface StabilityProblem {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}
```

`changes` names every added, removed, and newly deprecated entry. A removed entry is `breaking: true`; it is
`announced: true` only when the baseline deprecated it, named a replacement, and the candidate version reached
`removeIn`. Additions and new deprecations are `breaking: false` and `announced: true`. `passed` is true exactly when
`problems` is empty, so an announced removal is still visible in the report without failing it.

`checkStabilityCompatibility` takes two already-parsed snapshots. Parse both first, so an invalid document is a parse
problem rather than a report about unclear input.

## Diagnostics

All codes start with `stability.`. Problems from parsing point at the document they read; compatibility problems
point at the baseline entry that broke the promise.

| Code | Reported at | When |
| --- | --- | --- |
| `stability.invalid-snapshot` | the document or the entry | the value is not an object, `entries` is not an array, or an entry field has the wrong shape |
| `stability.version` | `/version` | the snapshot or migration input speaks a version this build does not read |
| `stability.surface` | `/entries/<i>/surface` | `surface` is not `cli`, `schema`, or `sdk` |
| `stability.state` | `/entries/<i>/state` | `state` is not `active` or `deprecated` |
| `stability.duplicate-entry` | `/entries/<i>` | two entries share one `surface` and `id` |
| `stability.invalid-migration` | `/surface/<i>` | a version-0 string is not `surface:id` with a known surface and a non-empty id |
| `stability.unannounced-breaking` | baseline `/entries/<i>` | an `active` entry is removed |
| `stability.missing-replacement` | baseline `/entries/<i>` | a `deprecated` entry is removed but names no replacement |
| `stability.early-removal` | baseline `/entries/<i>` | a `deprecated` entry is removed before its `removeIn` |

A refusal always returns no snapshot or no passing report. A consumer cannot mistake a failure for an empty surface.

## Fixtures

`test/fixtures/verified-change/stability-contract/` holds the representative cases:

| Fixture | Expected |
| --- | --- |
| `previous-0.2.8.json` | a version-0 surface with two CLI commands, two schemas, and three SDK exports |
| `migrated-0.2.8.json` | the expected version-1 snapshot of `previous-0.2.8.json`, in the same order |
| `candidate-0.3.0.json` | a compatible candidate: one deprecation and one addition |
| `expected-compatible.json` | the version-1 report for the migrated baseline and `candidate-0.3.0.json` |
| `candidate-breaking.json` | a candidate that removes `cli:doctor` without deprecating it; refused |
| `baseline-deprecated.json` | a version-1 baseline with one deprecated SDK export, `removeIn` 0.3.0 |
| `candidate-announced.json` | removes the deprecated export at 0.3.0; announced and allowed |
| `candidate-early.json` | removes the deprecated export at 0.2.9; refused as early |

`test/stability-contract.test.ts` pins the fixtures and the expected report without calling the implementation.
`test/stability.test.ts` covers parsing, migration, the check, and the diagnostic paths.
`test/verified-change/stability-contract.test.ts` (`acc-030-stability-contract`) compiles the package into a
temporary folder and runs the same migration and checks from a clean project outside the repository.

An absent or unexecuted case fails the release gate: this note and the acceptance test are the ledger evidence until
the case is registered in `release/scope.json` with the release cut.

## Acceptance evidence

`acc-030-stability-contract` compiles with `tsc -p tsconfig.build.json` into a temporary folder and imports
`dist/stability/index.js` from a clean project outside the repository, with no engine source import and no network.
The observed result:

- `STABILITY_CONTRACT_VERSION` is `1` in the installed contracts entry;
- the version-0 fixture migrates to exactly `migrated-0.2.8.json`, with no problem, and a second migration returns
  the same bytes;
- the compatible candidate returns exactly `expected-compatible.json` and passes;
- the breaking candidate returns `stability.unannounced-breaking` at baseline `/entries/1` and fails;
- the announced removal passes, and the early removal returns `stability.early-removal` at baseline `/entries/0`;
- the same input gives the same report twice, and the snapshots are byte-identical after the run.
