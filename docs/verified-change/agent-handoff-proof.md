# Agent Handoff Proof

Status: version 1, specified for 0.3.0 (`030-agent-handoff-proof`, #1645, #1648, #1653). This note fixes
the public contract; the builder compiles into the package as `dist/trace/handoff-proof.js`, and its types
and `AGENT_HANDOFF_VERSION` ship from `@velella/mizzen/contracts`.

A handoff is only shareable when a fresh consumer can read a task, the change it proposed, the evidence and
checks behind it, and the work that is left, then verify and replay all of it without the process that
produced it. The proof is that public artifact: one canonical JSON document built from a parsed
`TraceDocument`. It reuses `src/contracts/trace.ts` for the task, snapshot, events, receipts, and statuses,
so it adds no second trace format and no place for private model reasoning.

Building, verifying, and replaying are local and deterministic. No clock, network, environment, file read,
or producer state decides a value, and the same trace and access list give the same proof bytes.

## Version boundary

- `AGENT_HANDOFF_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- The proof reads a trace that `parseTrace` already accepts. A trace that cannot be parsed is refused, not
  repaired; a future trace format is a new handoff version.
- An added proof field keeps version 1. Removing a field, or changing what `state`, `withheld`, `change`,
  `evidence`, `checks`, or `remaining` mean, bumps the version.
- The proof never claims verification: `verified` is absent from the document. Verification is the result
  of reading it, not a flag the producer writes about itself.

## Input shape

`buildAgentHandoffProof(input)` takes:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `trace` | yes | The parsed `TraceDocument` to project. It is parsed again before use. |
| `access` | no | One `{ reference, visibility }` per reference; a reference absent here is public. |
| `audience` | no | Audiences the reader holds; empty or absent means the public reader. |

`visibility` is the page vocabulary: `"public"`, `"private"` (nobody), or a non-empty list of audiences. A
reader sees a reference exactly when every audience it names is in `audience`. A top-level field version 1
does not name is refused with `agent-handoff.unknown-key` instead of being guessed or dropped.

## Output shape

The builder returns exactly one of:

- an `AgentHandoffProof` with every list in a stable order;
- a list of `{ path, code, message }` problems, and no proof.

The proof carries:

| Field | Meaning |
| --- | --- |
| `version` | `1`. |
| `format` | `"mizzen-agent-handoff-proof"`. |
| `task` | The trace's task id and one-sentence goal. |
| `snapshot` | The trace's input snapshot id. |
| `state` | The status of the last event, or `null`. |
| `sourceTrace` | The id of the trace the proof was built from, before filtering. |
| `audience` | The reader's audiences, sorted; empty for the public reader. |
| `change` | Receipts of kind `patch`, `proof`, or `diff`, in trace order. |
| `evidence` | Every safe reference the proof carries, sorted and deduplicated. |
| `checks` | Every `verify` event with its status and, when readable, its result. |
| `remaining` | Every failed, refused, or skipped event, with its reason when the trace kept one. |
| `withheld` | How many references were withheld from this reader. |
| `trace` | The source trace with withheld references removed, so replay needs no producer state. |
| `digest` | SHA-256 over the proof without `digest`. |

The filtered `trace` is a valid trace in its own right: its id is derived from its filtered content, so
`parseTrace` still accepts it and `replayTrace` still checks it. `sourceTrace` keeps the link to the original.

## Public filtering

A proof is a public artifact. Before either format is written:

- a receipt whose reference the reader may not see is removed from `change`, `evidence`, and `trace.receipts`;
- an event whose `result`, `file`, or `links.pack`/`patch`/`transaction`/`diff` the reader may not see keeps
  the event but drops that field (`result` becomes `null`), so the fact that a step ran survives while the
  restricted value does not;
- `withheld` counts every dropped receipt, result, file, or link.

Because the proof copies only named fields from a parsed trace, free text is already the trace's redacted
value: a machine-local path or credential cannot ride along in a goal, reason, or capability. Chain-of-thought
fields are refused by `parseTrace` and have no proof field at all.

## Verification

`verifyAgentHandoffProof(value, options)` reads an untrusted JSON value and returns
`{ ok, proof?, digest, snapshot, problems }`. It checks:

1. the value is one object with no field version 1 does not name;
2. `version` is `1` and `format` is the exact string;
3. the embedded trace parses, including its derived id and every safe reference;
4. `digest` matches the canonical proof without it;
5. `snapshot` matches the trace's snapshot, and `options.snapshot` when it is given;
6. each `change` receipt, `evidence` reference, `check`, and `remaining` entry is backed by the trace: a
   proof cannot claim a check, a reference, or a piece of remaining work the trace does not carry;
7. `task`, `state`, and `withheld` agree with the trace.

A failed verification returns no proof. A consumer that needs only the summary still reads it through
verification, so a tampered byte or a removed check is visible rather than silently accepted.

## Replay

`replayAgentHandoffProof(value, options)` verifies first, then replays the embedded trace with
`replayTrace`. A proof that fails verification is never replayed, and `replay` is absent. Replay compares
events, input hashes, and result references; timing values are never compared, so two runs with the same
events replay alike.

## Canonical representation

`agentHandoffProofJson(proof)` writes canonical JSON: object keys sorted at every level, no insignificant
whitespace, and exactly one trailing LF. Two builds from the same trace, access list, and audience are
byte-identical.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, and one sentence that says what to write
instead.

| Code | When |
| --- | --- |
| `agent-handoff.version` | `version` is not 1, or the value is not an object. |
| `agent-handoff.unknown-key` | A field version 1 does not name, at the top level or in a check or remaining entry. |
| `agent-handoff.trace` | The trace does not parse; the message keeps the trace's own code and the path is prefixed with `/trace`. |
| `agent-handoff.access` | An access entry is not an object with a reference and a visibility. |
| `agent-handoff.duplicate-access` | Two access entries name one reference. |
| `agent-handoff.visibility` | A visibility is not `public`, `private`, or a list of audiences. |
| `agent-handoff.audience` | `audience` is not a list of non-empty names. |
| `agent-handoff.format` | `format` is not `mizzen-agent-handoff-proof`. |
| `agent-handoff.digest` | `digest` is missing, malformed, or does not match the proof. |
| `agent-handoff.snapshot` | The proof's snapshot differs from the trace's or the expected one. |
| `agent-handoff.summary` | A published task, state, change, evidence, check, remaining entry, or count is not backed by the trace. |

## Fixtures

`test/fixtures/verified-change/agent-handoff-proof/` holds the representative cases:

- `trace.json` — a context pack, a decision, an edit, a passing check, a failing check on a staff-only page,
  a handoff event, and receipts for pack, proof, verification, and diff.
- `expected.json` — the access list and the public and staff summaries: which change, evidence, checks, and
  remaining work each reader sees, and how many references are withheld.
- `unsafe-trace.json` — an edit whose result is an absolute local path, which the trace contract refuses.
- `proof.json` — the exact bytes of the public proof.

`test/agent-handoff-proof-contract.test.ts` checks the fixture against the trace and visibility contracts.
`test/agent-handoff-proof.test.ts` covers building, the public and staff filtering, every diagnostic,
deterministic ordering, digest tampering, summary claims the trace does not carry, and replay.
`test/verified-change/agent-handoff-proof.test.ts` (`acc-030-agent-handoff-proof`) compiles the package into
a temporary folder, symlinks `node_modules` and `schema`, copies the fixture to a clean project, imports
`trace/handoff-proof.js`, and compares the JSON bytes, the verify result, and the replay result. An absent or
unexecuted case fails the release gate.

## Conformance

A producer conforms when the proof it builds from the fixture trace and access list is byte-identical to
`proof.json`, and when an absolute-path result is refused with `agent-handoff.trace`. A consumer conforms
when it verifies and replays the checked-in proof without importing the engine and agrees that the staff-only
references are absent. Conformance is claimed only for the fields the fixtures exercise. Registering this
scenario in the release ledger happens with the release epic, which owns `release/scope.json`; this note and
the acceptance test are the ledger evidence until then.
