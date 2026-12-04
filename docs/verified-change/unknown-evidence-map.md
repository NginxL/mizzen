# Unknown evidence map

Status: version 1, specified for 0.3.0 (`030-unknown-evidence-map`, #1549, #1634, #1639, #1641). This note fixes the
public contract; the builder compiles into the package as `dist/evidence/unknown-map.js`, and its types and
`UNKNOWN_EVIDENCE_MAP_VERSION` ship from `@velella/mizzen/contracts`.

An unknown is only shareable when a reader can see the exact source span, the scope it belongs to, why it is unknown,
and the evidence id that would settle it. The map is that public artifact: one canonical JSON document and one HTML
page built from unknowns and the versioned evidence vocabulary. It adds no second evidence format: every needed id is
read by `readEvidenceVocabulary`, and an entry closes only when that record is `verified` for the same snapshot.

The map is deterministic and offline. The same input gives the same JSON and HTML bytes, with no clock, network read,
environment value, or local absolute path deciding anything.

## Version boundary

- `UNKNOWN_EVIDENCE_MAP_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 owns the field names below. A top-level field version 1 does not name is refused with
  `unknown-evidence.unknown-key` instead of being guessed or dropped.
- The evidence it reads is `EVIDENCE_VOCABULARY_VERSION` 1. A future vocabulary version is a new map version; the
  builder never invents a state the vocabulary does not name.
- An additive field keeps version 1. A change to what `resolved` means, to the reconciliation kinds, or to an
  existing field bumps the version.

The contract types live in `src/contracts/unknown-evidence.ts` and are type-only. The implementation lives in
`src/evidence/unknown-map.ts`, so the package entry stays `version` only and the public subpaths stay `.`,
`./contracts`, `./reports`, and `./package.json`. A consumer imports the compiled module from the installed package,
as the acceptance test does:

```ts
import {
  createUnknownEvidenceMap,
  reconcileUnknownEvidenceMaps,
  unknownEvidenceHtml,
  unknownEvidenceJson,
} from "./node_modules/@velella/mizzen/dist/evidence/unknown-map.js";
```

## Input shape

`createUnknownEvidenceMap(input)` accepts:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `snapshot` | yes | The snapshot id the unknowns and evidence are read against, non-empty. |
| `asOf` | yes | A fixed `YYYY-MM-DD` day; the clock is never read. |
| `maxAgeDays` | yes | Whole days an evidence entry stays fresh; zero or more. |
| `public` | yes | The unknown ids a public artifact may name. Every other unknown is withheld. |
| `unknowns` | yes | `[{ id, source, scope, reason, neededEvidence }]`; one unknown per id. |
| `evidence` | yes | `EvidenceEntryInput[]`, exactly as the versioned evidence vocabulary reads them. |

`source` is a `SourcePos`: a repository-relative `file` with forward slashes and 1-based inclusive lines and columns.
`endLine` is never before `line`, and on one line `endColumn` is never before `column`. A span that is absolute, uses
backslashes, or escapes with `..` is refused with `unknown-evidence.source`.

`scope` is a list of `{ kind, value }` limits, where `kind` is `surface`, `behavior`, `platform`, or `version`, and
`value` is non-empty. An empty list means the unknown applies everywhere. The report sorts scope by kind then value.

`reason` is `{ code, message }`. The code is `unknown`, `unsupported`, `documentation-gap`, or `review-required`; the
message is the author's sentence and must be non-empty. A code without a message is refused, so an unknown never
reaches a reader without a stated reason.

`neededEvidence` names the one evidence id whose `verified` record would close the entry. It is written even when no
entry exists: the vocabulary reports the id `missing`, and the map keeps the unknown open.

## Output shape

The builder returns exactly one of:

- an `UnknownEvidenceReport` with every list sorted;
- a list of `{ path, code, message, pos? }` problems, and no report.

The report carries `version`, `format` (`"mizzen-unknown-evidence-map"`), `snapshot`, `counts`, `unknowns`, and
`withheld`.

- `unknowns` is the public unknowns sorted by id. Each entry has `id`, `source`, sorted `scope`, `reason`,
  `neededEvidence`, `status`, and one `evidence` record.
- `status` is `resolved` exactly when the needed evidence record's state is `verified`. It is `open` for `stale`,
  `missing`, `unknown`, and `invalid`.
- `evidence` carries the needed id, its vocabulary `state`, `resolved`, the vocabulary `reason`, the credential-free
  `https:` evidence `source` when it is public, and the evidence `snapshot` id when the record has one.
- `counts` has `unknowns` (public), `open`, `resolved`, and `withheld` (left out because their ids are not public).
- `withheld` repeats the withheld count for a reader that only reads the tail of the document.

A resolved citation is the only way an entry closes. A skipped test, a failed run, a stale benchmark, a missing id,
and another snapshot all stay open; the map never treats absence as success.

## Public filtering

Only unknown ids named in `public` are rendered. The report counts the rest, and the HTML prints that count. Evidence
that no public unknown needs is not printed, even when the input carries it. A citation's source is published only
when it is a credential-free `https:` URL; any other origin is omitted rather than leaking a local path. A withheld
unknown's id, source span, scope, reason, and needed evidence never appear in the JSON or HTML.

## Reconciliation

`reconcileUnknownEvidenceMaps(baseline, current)` compares two already-built public maps:

```ts
interface UnknownEvidenceComparison {
  readonly version: 1;
  readonly baseline: string;   // earlier snapshot id
  readonly current: string;    // later snapshot id
  readonly changes: readonly UnknownEvidenceChange[];
  readonly stable: readonly UnknownEvidenceEntry[];
}

interface UnknownEvidenceChange {
  readonly id: string;
  readonly change: "added" | "removed" | "resolved" | "reopened" | "changed";
  readonly from?: "open" | "resolved";
  readonly to?: "open" | "resolved";
}
```

An entry is stable when its source, scope, reason, needed evidence, and status are unchanged. A stable open entry that
becomes resolved is `resolved`; a stable resolved entry that becomes open is `reopened`. A changed definition is
`changed` even when the status happens to rise, so a new needed evidence id cannot masquerade as the old unknown
closing. An entry only in the later map is `added`; one only in the earlier map is `removed`. Changes and stable
entries are sorted by id, so reversing either map's input arrays gives the same comparison.

The acceptance fixture publishes two snapshots: the baseline keeps all five public unknowns open, and the current
snapshot resolves two only through verified records. A failed run and a missing id keep their entries open, a changed
needed evidence id is reported as `changed`, one entry is added, and one is removed.

## Canonical representation and rendering

`unknownEvidenceJson(report)` writes canonical JSON: object keys sorted at every level, no insignificant whitespace,
and exactly one trailing LF.

`unknownEvidenceHtml(report)` writes one deterministic page. It prints the snapshot, the counts, then one article per
public unknown with its status, reason, scope, a link to `source#line`, the needed evidence id, and its state and
reason. Text and attributes are escaped. The page carries no script, no stylesheet, no external resource, and no value
outside the public report.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, one sentence that says what to write instead, and
the exact input `source` when one is valid.

| Code | When |
| --- | --- |
| `unknown-evidence.version` | `version` is not 1, or the input is not an object. |
| `unknown-evidence.unknown-key` | A top-level field version 1 does not name. |
| `unknown-evidence.type` | `snapshot`, `asOf`, `maxAgeDays`, `public`, `unknowns`, or `evidence` has the wrong shape. |
| `unknown-evidence.snapshot` | `snapshot` is empty. |
| `unknown-evidence.as-of` | `asOf` is not a single `YYYY-MM-DD` day. |
| `unknown-evidence.max-age` | `maxAgeDays` is not a non-negative whole number. |
| `unknown-evidence.unknown` | An unknown has an empty id, or is not an object. |
| `unknown-evidence.source` | An unknown source is not a repository-relative position. |
| `unknown-evidence.scope` | A scope is not a list of `{ kind, value }` limits with a known kind and non-empty value. |
| `unknown-evidence.reason` | A reason is not an object with a known code and a non-empty message. |
| `unknown-evidence.needed-evidence` | `neededEvidence` is not a non-empty evidence id. |
| `unknown-evidence.duplicate-unknown` | Two unknowns share one id. |
| `unknown-evidence.duplicate-public` | `public` names one id twice. |
| `unknown-evidence.unknown-public` | `public` names an id no unknown has. |
| `unknown-evidence.evidence` | An evidence entry is not an `EvidenceEntryInput`. |

Every problem is reported before a report is built, because a report over a guessed shape would not be the one a
consumer reads. Problems are sorted by path, then code, then message.

## Fixture and expected results

`test/fixtures/verified-change/unknown-evidence-map/` holds the representative cases:

- `baseline-input.json` — snapshot `snap-1`, five public unknowns and one withheld, with a skipped test, a stale
  benchmark, and three missing evidence ids; every public entry stays open.
- `current-input.json` — snapshot `snap-2`; a passed test resolves `install-offline`, a benchmark resolves
  `changed-gap`, a failed CI run keeps `windows-supported` open, a missing id keeps `telemetry-default` open, one
  unknown is added, and one is removed.
- `expected.json` — the pinned counts, per-entry statuses, evidence states, reconciliation changes, stable ids, and
  diagnostic codes and positions.
- `duplicate-unknown-input.json` — two unknowns share an id; the second source positions
  `unknown-evidence.duplicate-unknown`.
- `unknown-public-input.json` — `public` names an unknown that does not exist; `unknown-evidence.unknown-public`.

`test/unknown-evidence-map-spec.test.ts` checks the fixtures against the contract without calling the implementation.
`test/unknown-evidence-map.test.ts` covers the builder, the resolve-only-on-verified rule, public filtering,
reconciliation, deterministic ordering, and every diagnostic.
`test/verified-change/unknown-evidence-map.test.ts` is case `acc-030-unknown-evidence-map`: it compiles the package
into a temporary folder, copies the fixtures to a clean project, imports `evidence/unknown-map.js`, and compares the
checked-in JSON and HTML bytes and the positioned diagnostic. An absent or unexecuted case fails the release gate.

Registering this scenario in `release/scope.json` happens with the release epic, which owns the ledger; this note and
the installed acceptance case are the ledger evidence until then.
