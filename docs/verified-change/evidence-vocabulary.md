# Versioned evidence vocabulary

Status: implemented for 0.3.0 (`030-evidence-vocabulary`, #1533, #1583, #1588, #1593). This note fixes the public
contract; the engine is not part of it.

One evidence record is read with one state: `verified`, `stale`, `missing`, `unknown`, or `invalid`. Every record
carries the reason, the source, and the snapshot binding that produced its state. An absent signal stays absent: an
evidence entry with no observation is `missing`, a benchmark with no value is `unknown` and has no value, and neither
is ever read as zero or `verified`.

## Terms

- **Evidence** is one recorded result with a stable id, a source, a snapshot, and an optional signal.
- **Source** is the producer kind (`test`, `ci`, or `benchmark`) and the origin it recorded, such as a CI run address.
  The reader never derives an origin.
- **Snapshot binding** is the snapshot id the evidence names, the snapshot id the reader asked about, and whether they
  match. A record with evidence always carries the binding, matched or not.
- **Signal** is the observation: an outcome for a test or CI run, or a metric, unit, and value for a benchmark. Every
  part is optional and absence is meaningful.
- **As-of day** is the fixed `YYYY-MM-DD` the read happens on. The reader never reads the clock.

## States and reasons

| State | Reason code | When |
|---|---|---|
| `verified` | `evidence.verified` | the snapshot matches, the execution time is valid and not future, the entry is fresh, and the signal settles it (a passed outcome or a measured value) |
| `stale` | `evidence.expired` | everything above, but the execution day is more than `maxAgeDays` before the as-of day |
| `missing` | `evidence.absent` | a cited id has no entry |
| `missing` | `evidence.no-observation` | the entry records no observation, or an empty one |
| `unknown` | `evidence.no-value` | a metric is recorded without a value; the value is unknown, not zero |
| `unknown` | `evidence.no-execution-time` | the entry records no execution time, so its age is unknown |
| `unknown` | `evidence.future` | the execution time is after the as-of day |
| `unknown` | `evidence.skipped` | the outcome is `skipped`, which is not a pass |
| `invalid` | `evidence.snapshot-mismatch` | the entry names another snapshot |
| `invalid` | `evidence.failed` | the outcome is `failed` |
| `invalid` | `evidence.duplicate-id` | the id is recorded more than once |
| `invalid` | `evidence.invalid-source` | the source has an empty origin |
| `invalid` | `evidence.invalid-execution-time` | the execution time is not UTC `YYYY-MM-DDTHH:mm:ssZ` or with three fractional digits |
| `invalid` | `evidence.invalid-observation` | a value is recorded without its metric and unit |

The reasons are checked in that order. A failed run is `invalid` even when it is stale; a snapshot mismatch is
`invalid` even when the run passed; a skipped run is `unknown`, never `verified`.

`ageDays` is written only for `verified` and `stale`, where freshness decided the state. `executedAt` is written for
every state once it is valid. `observation` is copied unchanged, so a recorded `0` stays `0` and an absent value keeps
the key absent.

## Version boundary

`EVIDENCE_VOCABULARY_VERSION` is `1`, exported from `@velella/mizzen/contracts`, and every report carries it as
`format`. Additive states, reasons, or fields keep version 1; a change to what a state means, to the reason order, or
to an existing field bumps it. The contract types live in `src/contracts/evidence.ts` and are type-only; the reader
lives in `src/evidence/vocabulary.ts`, so the package entry stays `version` only.

## Input

```ts
interface EvidenceVocabularyInput {
  readonly snapshot: string;              // the snapshot being read, non-empty
  readonly asOf: string;                  // YYYY-MM-DD; the clock is never read
  readonly maxAgeDays: number;            // whole days, zero or more
  readonly required?: readonly string[];  // ids a claim cites; an absent id is reported missing
  readonly entries?: readonly EvidenceEntryInput[];
}

interface EvidenceEntryInput {
  readonly id: string;
  readonly source: { readonly kind: "test" | "ci" | "benchmark"; readonly origin: string };
  readonly snapshot: string;
  readonly executedAt?: string;
  readonly observation?: {
    readonly outcome?: "passed" | "failed" | "skipped";
    readonly metric?: string;
    readonly unit?: string;
    readonly value?: number;
  };
  readonly pos?: SourcePos;               // where the entry is written, for diagnostics only
}
```

## Output

```ts
interface EvidenceVocabularyReport {
  readonly format: 1;
  readonly snapshot: string;
  readonly records: readonly EvidenceRecord[];  // one per id, sorted by id
  readonly problems: readonly EvidenceProblem[]; // sorted by position
}

interface EvidenceRecord {
  readonly id: string;
  readonly status: "verified" | "stale" | "missing" | "unknown" | "invalid";
  readonly reason: { readonly code: EvidenceReasonCode; readonly message: string };
  readonly source?: { readonly kind: "test" | "ci" | "benchmark"; readonly origin: string };
  readonly snapshot?: { readonly id: string; readonly expected: string; readonly matches: boolean };
  readonly executedAt?: string;
  readonly ageDays?: number;
  readonly observation?: EvidenceObservation;
}

interface EvidenceProblem {
  readonly code: "evidence.duplicate-id" | "evidence.invalid-entry";
  readonly severity: "error";
  readonly message: string;
  readonly pos?: SourcePos;
}
```

A `missing` record for an id with no entry has no `source` and no `snapshot`; the reader never fabricates them. Two
runs over the same input return the same report, in the same order. Entries are sorted by id and then by their
canonical text before reading, so a duplicate keeps the first canonical entry and the caller's array order never
changes the result. The reader throws when `snapshot` is empty, `asOf` is not a valid day, or `maxAgeDays` is not a
non-negative integer: those are input errors, not evidence states.

## Positioned diagnostics

`problems` reports the input's own faults, at the entry's `pos` when it has one:

| Code | Reported at | When |
|---|---|---|
| `evidence.duplicate-id` | the duplicate entry's `pos` | one id is recorded more than once; the record is `invalid` and names the first canonical entry |
| `evidence.invalid-entry` | the entry's `pos` | the id is empty; the entry is skipped |

A record's own state is not a `problem`: a consumer reads `status` and `reason` for every record and must not read an
empty `problems` list as success.

## Mapping the existing evidence report

The engine already writes a status and a reason for each cited evidence id in `.mizzen/evidence.json`. The vocabulary
maps them without changing that output:

| Existing reason | Public state | Public reason |
|---|---|---|
| fresh and matching | `verified` | `evidence.verified` |
| `expired-evidence` | `stale` | `evidence.expired` |
| `missing-evidence` | `missing` | `evidence.absent` |
| `future-evidence` | `unknown` | `evidence.future` |
| a skipped test or CI run | `unknown` | `evidence.skipped` |
| a benchmark with no value | `unknown` | `evidence.no-value` |
| `snapshot-mismatch`, `commit-mismatch`, `configuration-mismatch`, `artifact-mismatch` | `invalid` | `evidence.snapshot-mismatch` |
| `nonpassing-tests`, `nonpassing-ci` | `invalid` | `evidence.failed` |
| `unknown-surface`, `invalid-subject`, `unrelated-evidence` | `invalid` | the record keeps its existing reason |

The existing report keeps its own `unverified` spelling; the vocabulary never rewrites it in place. A consumer that
needs the five states reads the vocabulary report and gets the reason, source, and snapshot binding for each one.

## Fixture and expected results

`test/fixtures/verified-change/evidence-vocabulary/` holds the representative read and its expected report:

- `input.json` and `expected.json`: eleven entries and one cited id with no entry, covering all five states. The
  fixture includes a fresh pass, a stale pass, a failed run, a snapshot mismatch, a future run, a skipped run, an
  entry with no observation, an entry with no execution time, a benchmark with no value, a recorded zero, and a
  required id with no entry.
- `duplicate.json` and `expected-duplicate.json`: one id recorded twice; the record is `invalid` with
  `evidence.duplicate-id`, and one positioned problem names the duplicate entry.

The contract is exercised by `test/evidence-vocabulary-contract.test.ts` from the source tree, and by
`test/verified-change/evidence-vocabulary.test.ts` from the compiled package artifact. The installed case id is
`acc-030-evidence-vocabulary`.

## Compiled evidence

`node --test test/verified-change/evidence-vocabulary.test.ts` compiles the package with `tsconfig.build.json` into a
temporary folder and imports `evidence/vocabulary.js` from it, as a consumer of the artifact does, then reports:

```text
✔ the compiled package reads every state with its reason, source, and snapshot
✔ the compiled package keeps an absent signal absent instead of zero or verified
✔ the compiled package reports a duplicate id at its entry span
```

The reader imports only `data/canonical.ts`, `contracts/version.ts`, and `dates/as-of.ts`, so the compiled case needs
no engine state and no package resolution beyond Node itself. For the absent entry it observes:

```text
test-required-absent  missing  evidence.absent  No evidence is recorded for this id.
                      source: absent  snapshot: absent
```

For the benchmark that names a metric without a value it observes `unknown` with `evidence.no-value`, and its
`observation` has no `value` key; the benchmark that records `0` is `verified` with `value: 0`. An absent or
unexecuted case leaves the release scope entry unproven; this note is the ledger evidence until the case is registered
in `release/scope.json` with the release cut.
