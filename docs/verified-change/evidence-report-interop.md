# SARIF, JUnit, and coverage evidence

Status: implemented for 0.3.0 (`030-evidence-report-interop`, #1545, #1600, #1620, #1625). This note fixes the
public contract; the engine is not part of it.

A SARIF 2.1.0 log, a JUnit XML report, and an LCOV coverage tracefile become normalized evidence without starting the
tool that wrote them. Every result keeps the report's source and snapshot binding, so a broken report, an unsupported
version, an unresolved source, or another snapshot can never become `verified`. Reading is pure: it parses text,
reads no clock, reaches no network, and writes nothing.

## Terms

- **Report** is one text file written by a producer, plus the source and snapshot the caller records for it.
- **Source** is the producer kind (`test`, `ci`, or `benchmark`) and the HTTPS origin it names. The reader never
  derives an origin from the text.
- **Snapshot binding** is the id recorded with the report, the id the reader asks about, and whether they match.
- **Record** is one normalized result: one SARIF result or clean run, one JUnit testcase, or one coverage file.
- **State** is the versioned evidence state: `verified`, `stale`, `missing`, `unknown`, or `invalid`. This reader
  never produces `stale`; freshness needs an execution time that these formats do not give it.

## Version boundary

`EVIDENCE_REPORT_INTEROP_VERSION` is `1`, exported from `@velella/mizzen/contracts`. Every report carries it as
`version`. The types live in `src/contracts/evidence-report.ts` and are type-only; the reader lives in
`src/evidence/interop.ts`, so the package entry stays `version` only. Additive formats, reasons, or fields keep
version 1; a change to what a state means, to the record order, or to an existing field bumps it.

## Public interface

The installed package ships the compiled module; the public subpaths stay `.`, `./contracts`, `./reports`, and
`./package.json`. A consumer imports `dist/evidence/interop.js` from the installed package, as the acceptance case
does:

```ts
import { readEvidenceReport } from "./node_modules/@velella/mizzen/dist/evidence/interop.js";
```

| Export | Signature | Meaning |
| --- | --- | --- |
| `readEvidenceReport` | `(input: EvidenceReportInput) => EvidenceReport` | Parses one report and returns normalized evidence. It throws only for an empty `id`, `snapshot`, or `expectedSnapshot`; every report fault is a state. |

## Input

```ts
interface EvidenceReportInput {
  readonly id: string;                 // stable evidence id for the whole report
  readonly format: "sarif" | "junit" | "coverage";
  readonly text: string;               // the report bytes, parsed and never executed
  readonly source: { readonly kind: "test" | "ci" | "benchmark"; readonly origin: string };
  readonly snapshot: string;           // the snapshot recorded with the report
  readonly expectedSnapshot: string;   // the snapshot the reader asks about
  readonly path?: string;              // diagnostic position; defaults to id
}
```

The source is resolved only through an HTTPS origin without credentials. A `file:` path, an empty origin, or a URL
with credentials is `invalid` with `evidence-report.unresolved-source`, even when the text itself is well formed.

## Output

```ts
interface EvidenceReport {
  readonly version: 1;
  readonly format: "sarif" | "junit" | "coverage";
  readonly id: string;
  readonly snapshot: { readonly id: string; readonly expected: string; readonly matches: boolean };
  readonly status: "verified" | "stale" | "missing" | "unknown" | "invalid";
  readonly reason: { readonly code: EvidenceReportReasonCode; readonly message: string };
  readonly records: readonly EvidenceReportRecord[]; // sorted by id
  readonly problems: readonly EvidenceReportProblem[]; // sorted by position, then code
}

interface EvidenceReportRecord {
  readonly id: string;                 // `<report id>#<stable key>`
  readonly status: "verified" | "stale" | "missing" | "unknown" | "invalid";
  readonly reason: EvidenceReportReason;
  readonly source: EvidenceSource;
  readonly snapshot: EvidenceSnapshotBinding;
  readonly location?: { readonly path: string; readonly line?: number; readonly column?: number };
  readonly observation?: EvidenceObservation;
}

interface EvidenceReportProblem {
  readonly code: "evidence-report.unreadable" | "evidence-report.unsupported-version"
    | "evidence-report.unresolved-source" | "evidence-report.snapshot-mismatch";
  readonly severity: "error";
  readonly message: string;
  readonly pos?: SourcePos;
}
```

`problems` names faults with the report itself, not with one result. A non-empty `problems` list always means
`status: "invalid"`, an empty `records` list, and no fabricated evidence. `status` is `verified` only when every
record is verified and no problem exists; one failed result keeps the whole report `invalid`.

## States and reasons

| State | Reason code | When |
|---|---|---|
| `verified` | `evidence-report.verified` | the source and snapshot match, and the result records a pass or a coverage value |
| `invalid` | `evidence-report.failed` | a SARIF error, a JUnit failure or error |
| `unknown` | `evidence-report.unsettled` | a SARIF `warning`, `note`, or `none` finding, which is not a pass |
| `unknown` | `evidence-report.skipped` | a skipped JUnit testcase |
| `unknown` | `evidence-report.no-value` | a coverage file with no countable line |
| `missing` | `evidence-report.empty` | a readable report with no result at all |
| `invalid` | `evidence-report.unreadable` | malformed JSON, XML, or LCOV, or the wrong structure |
| `invalid` | `evidence-report.unsupported-version` | a SARIF version other than `2.1.0` |
| `invalid` | `evidence-report.unresolved-source` | a source that is not an HTTPS origin without credentials |
| `invalid` | `evidence-report.snapshot-mismatch` | a snapshot other than the one read |

An absent signal stays absent: a SARIF warning has no observation, and a coverage file with zero countable lines has
no value. Neither is read as zero or verified.

## Format mapping

**SARIF 2.1.0** — one record per result, plus one `verified` pass for a run that reported no result.

| SARIF | Record |
|---|---|
| `runs[].tool.driver.name` | the id key, `sarif` when absent |
| `results[].ruleId` | the id key, `result` when absent |
| `results[].level: "error"` | `invalid`, `evidence-report.failed`, `outcome: "failed"` |
| `results[].level: "warning"`, `"note"`, `"none"`, or absent | `unknown`, `evidence-report.unsettled` |
| `locations[0].physicalLocation.artifactLocation.uri` and `region.startLine`/`startColumn` | `location`, when a uri is present |

The SARIF version must be the string `2.1.0`; any other value is `evidence-report.unsupported-version`.

**JUnit XML** — one record per `<testcase>` inside a `<testsuite>`; nested suites are read. A document type
declaration is refused. A `<failure>` or `<error>` child is `invalid` with `outcome: "failed"`, `<skipped>` is
`unknown` with `outcome: "skipped"`, and every other testcase is `verified` with `outcome: "passed"`. The
`classname` and `name` attributes form the id key; `file` and `line` become the location.

**LCOV** — one record per `SF:` file, closed by `end_of_record`, with `metric: "coverage.lines"` and
`unit: "percent"`. `LF` and `LH` are used when present; otherwise the `DA` lines are counted. A `DA` checksum, `TN`,
`FN`, `FNDA`, `BRDA`, `BRF`, `BRH`, `FNF`, and `FNH` are read without changing the line summary. A file with zero
countable lines is `unknown` with no value.

## Positioned diagnostics

A parser position is kept on the problem when the format gives one:

| Format | Position |
|---|---|
| SARIF | the JSON error's line and column, or its character offset converted to one |
| JUnit | the XML parser's line and column |
| LCOV | the offending line, from column 1 to its last character |

Unsupported versions, unresolved sources, and snapshot mismatches have no position because no report character is
at fault. When the parser reports no position, `pos` stays absent; it is never invented.

## Determinism

Records are sorted by id and problems by position, then code. Result keys are built from the report's own names, not
from the order its array happens to use, so reversing a SARIF result list, a JUnit suite, or an LCOV file list gives
the same records. Two equal keys get `~2`, `~3` suffixes in canonical order. Two runs over the same input return the
same report.

## Fixture and expected results

`test/fixtures/verified-change/evidence-report-interop/` holds one input and one expected report per case:

- `sarif`: an ESLint error at `src/a.ts:12:3`, a warning, and a clean `tsc` run.
- `junit`: a passed testcase with a file and line, a failure, and a skip.
- `coverage`: a 50% file and a file with no countable line.
- `empty-sarif`: a readable report with no run result.
- `malformed-sarif`, `malformed-junit`, `malformed-coverage`: a broken report with its position.
- `unsupported-sarif`: SARIF `2.0.0`.
- `unresolved-source`: an empty origin.
- `snapshot-mismatch`: a report from another snapshot.

The contract is exercised by `test/evidence-report-contract.test.ts` from the source tree and
`test/evidence-report-interop.test.ts` from the implementation. The installed case id is
`acc-030-evidence-report-interop`, in `test/verified-change/evidence-report-interop.test.ts`. It compiles the package
with `tsc -p tsconfig.build.json` into a temporary folder, copies the fixtures to a clean project outside the
repository, imports `evidence/interop.js`, and compares every report.

An absent or unexecuted case leaves the release scope entry unproven; this note is the ledger evidence until the
case is registered in `release/scope.json` with the release cut. The release gate fails when the case is absent from
the clean run or returns any report that does not match its fixture.
