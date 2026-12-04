# Verification Timeline

Status: version 1, specified for 0.3.0 (`030-verification-timeline`, #1664, #1669, #1671). This note fixes the public
contract; the builder compiles into the package as `dist/trace/verification-timeline.js`, and its types and
`VERIFICATION_TIMELINE_VERSION` ship from `@velella/mizzen/contracts`.

A reader follows a change from the task through the files it changed, the checks that ran, the approvals that allowed
it, and the publish proposal it produced. The timeline is that public artifact: one deterministic HTML page and one
JSONL document built from a parsed `TraceDocument`. It reuses `src/contracts/trace.ts` for the task, snapshot, events,
receipts, and statuses, so it adds no second event format.

Trace receipts are the only receipt source. A `VerificationReceipt` carries hashed check, proof, and artifact bodies
that a trace receipt does not, so mapping one into the other would invent fields; a trace result with no trace receipt
is reported as a gap instead of a fabricated receipt.

Building is local and deterministic. No clock, network, environment, file read, or producer state decides a value, and
the same trace and access list give the same timeline bytes.

## Version boundary

- `VERIFICATION_TIMELINE_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- The timeline reads a trace that `parseTrace` already accepts. A trace that cannot be parsed is refused, not repaired;
  a future trace format is a new timeline version.
- An added entry field keeps version 1. Removing a field, or changing what an entry kind, a gap code, or `complete`
  means, bumps the version.

## Input shape

`buildVerificationTimeline(input)` takes:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `trace` | yes | The parsed `TraceDocument` to project. It is parsed again before use. |
| `access` | no | One `{ reference, visibility }` per reference; a reference absent here is public. |
| `audience` | no | Audiences the reader holds; empty or absent means the public reader. |

`visibility` is the page vocabulary: `"public"`, `"private"` (nobody), or a non-empty list of audiences. A reader sees
a reference exactly when every audience it names is in `audience`. A top-level field version 1 does not name is refused
with `verification-timeline.unknown-key` instead of being guessed or dropped.

## Entry kinds

Every event becomes exactly one entry, in trace order. No event is dropped.

| Kind | Recorded event |
| --- | --- |
| `change` | `kind: "edit"`, including a refused or failed edit. |
| `check` | `kind: "verify"`, including a failed, refused, or skipped check. |
| `approval` | `kind: "approval"`, including a refused approval. |
| `publish` | `kind: "tool"` whose capability begins with `publish`, such as `publish.propose`. |
| `event` | Every other recorded event: context, decision, refusal, handoff, and tools that are not a publish proposal. |

The task itself is the timeline header (`task`, `snapshot`, and `sourceTrace`), not an entry, so an event sequence
always names one recorded event.

Each entry carries `sequence`, `kind`, `capability`, and `status`, plus the safe `file`, `result`, `receipt`, `links`,
`reason`, and `policy` values the trace recorded. A skipped or failed event keeps its status; unresolved work is stated,
never removed.

## Gaps

A gap is a problem the timeline will not hide. It stays on the entry that caused it, and the same record appears in
`gaps` in entry order. `complete` is true exactly when `gaps` is empty.

| Code | When |
| --- | --- |
| `verification-timeline.missing-receipt` | An entry publishes a visible `result`, and no trace receipt names that reference. |
| `verification-timeline.invalid-approval` | An `approval` entry has a status other than `ok`. |

A failed check is not a gap: its status already says it failed. A result the reader may not see is withheld rather than
counted as missing, because the reader cannot know whether a receipt exists for a reference it may not read.

## Public filtering

A timeline is a public artifact. Before either format is written:

- a `result`, `file`, or link reference the reader may not see is removed and counted in `withheld`;
- a receipt whose reference the reader may not see is removed from the entry and counted in `withheld`;
- the entry itself, its sequence, kind, capability, and status always survive, so the fact that a step ran does not
  disappear with the value it produced.

The `reason` and `policy` text is already the trace parser's redacted value, so a machine-local path or credential
cannot ride along in prose. Chain-of-thought fields are refused by `parseTrace` and have no timeline field.

## Ordering and replay

Entries are ordered by trace event sequence, which is already contiguous and free of gaps. Two builds from the same
trace and access list are identical, and `replayTrace` walks the same sequence, so a replay never disagrees with the
timeline's order. Timing values are never published; the timeline reads no `at` or `durationMs` field.

## Canonical representation

`verificationTimelineJsonl(timeline)` writes one JSON object per line:

1. a `kind: "timeline"` header with `version`, `format`, `task`, `snapshot`, `sourceTrace`, `audience`, `complete`,
   `withheld`, and `gaps`;
2. one line per entry, in order.

Object keys are sorted at every level and the document ends with exactly one trailing LF. `verificationTimelineHtml`
writes one self-contained HTML page with the same order and the same gaps; it loads no script, stylesheet, or remote
asset.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, and one sentence that says what to write instead.

| Code | When |
| --- | --- |
| `verification-timeline.version` | `version` is not 1, or the value is not an object. |
| `verification-timeline.unknown-key` | A field version 1 does not name, at the top level or in an access entry. |
| `verification-timeline.trace` | The trace does not parse; the path is prefixed with `/trace`, and the message keeps the trace's own code. |
| `verification-timeline.access` | An access entry is not an object with a reference and a visibility. |
| `verification-timeline.duplicate-access` | Two access entries name one reference. |
| `verification-timeline.visibility` | A visibility is not `public`, `private`, or a list of audiences. |
| `verification-timeline.audience` | `audience` is not a list of non-empty names. |

## Fixtures

`test/fixtures/verified-change/verification-timeline/` holds the representative cases:

- `trace.json` — a context pack, a decision, an edit, a passing check, a failed check on a staff page, a failed check
  with no receipt, a refused approval, an accepted approval, two publish proposals, a refusal, and a handoff.
- `clean-trace.json` — a complete run with a receipt for every result and an accepted approval.
- `expected.json` — the access list and the public, staff, and clean summaries: entry kinds and statuses, visible
  results, gaps, and withheld counts.
- `unsafe-trace.json` — an edit whose result is an absolute local path, which the trace contract refuses.

`test/verification-timeline-contract.test.ts` checks the fixtures against the trace and visibility contracts.
`test/verification-timeline.test.ts` covers building, filtering, both gap codes, every diagnostic, deterministic order,
the JSONL header, and HTML escaping. `test/verified-change/verification-timeline.test.ts`
(`acc-030-verification-timeline`) compiles the package into a temporary folder, symlinks `node_modules` and `schema`,
copies the fixture to a clean project, imports `trace/verification-timeline.js`, and compares the JSONL and HTML bytes,
the gaps, and the replay order. An absent or unexecuted case fails the release gate.

## Conformance

A producer conforms when the timeline it builds from `trace.json` and the access list is byte-identical to
`timeline.jsonl` and `timeline.html`, and when reordering nothing changes the entry order. A consumer conforms when it
reads the JSONL header and entries without importing the engine, agrees that the missing receipt and the refused
approval are visible gaps, and finds no staff-only or private reference in the public output. Registering this
scenario in the release ledger happens with the release epic, which owns `release/scope.json`; this note and the
acceptance test are the ledger evidence until then.
