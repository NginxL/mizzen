# Decision Provenance Story

Status: version 1, specified for 0.3.0 (`030-decision-provenance-story`, #1635, #1640, #1642). This note
fixes the public contract; the builder compiles into the package as `dist/decisions/provenance.js`, and
its types and `DECISION_PROVENANCE_VERSION` ship from `@velella/mizzen/contracts`.

A decision is only shareable when a reader can follow it back to the decision it replaced, read that
predecessor's own source document, and see the semantic change that replaced it. The story is that public
artifact: one canonical JSON document and one HTML page built from parsed decision records. It reuses
`src/contracts/decisions.ts` for every status, rationale, link, alternative, citation, and span, so it
adds no second decision vocabulary.

Building is local and deterministic. No clock, network, environment, or file read decides a value, and
the same records give the same JSON and HTML bytes in any input order.

## Version boundary

- `DECISION_PROVENANCE_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- The story reads parsed `DecisionRecord` version 1 values, as `parseDecision` returns them. A future
  record format is a new story version; the builder never guesses a field it does not know.
- An added field keeps version 1. Removing a field, or changing what `complete`, `missing`, `withheld`,
  or a diff kind means, bumps the version.
- Records must already have passed the lifecycle and parsing contracts. A supersession cycle is refused
  with a positioned problem rather than rendered as a loop.

## Input shape

`createDecisionProvenanceStory(input)` takes:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `decision` | yes | The decision id to trace. |
| `records` | yes | Parsed `DecisionRecord[]`, including the predecessors and successors the story may read. |
| `allow` | no | Audiences the caller may read; without it, a record with an audience is withheld. |

A top-level field version 1 does not name is refused with `decision-provenance.unknown-key` instead of
being guessed or dropped.

## Output shape

The builder returns exactly one of:

- a `DecisionProvenanceStory` with every list in a stable order;
- a list of `{ path, code, message, pos? }` problems, and no story.

The story carries `version`, `format` (`"mizzen-decision-provenance-story"`), `decision`, `complete`,
`steps`, `gaps`, and `withheld`.

`steps` is the connected supersession chain:

1. walk `supersedes` back from the requested decision, oldest first;
2. then walk `supersededBy` forward from it, newest last.

Predecessors and successors are ordered by their `date` and then id, never by locale. An id named by
`supersedes` that no record holds is a `missing` step. A record whose audience the caller does not hold
is a `withheld` step, carrying only its id. Neither state is filled in.

Each step carries `id`, `state` (`present`, `missing`, or `withheld`), and for a present record its
`title`, `status`, `date`, `source`, `span`, `sections`, `alternatives`, `links`, `evidence`,
`supersedes`, `supersededBy`, `comparedTo`, `diff`, and `redacted`.

- `sections` is the source document's `context`, `decision`, and `rationale` in that order, each with its
  exact text and span.
- `alternatives` is sorted by name, with each rejection and span.
- `comparedTo` names the predecessor the diff was taken against; it is absent when there is no readable
  predecessor. A step with several predecessors compares against the latest dated one and keeps the
  others in `supersedes`.
- `complete` is true exactly when `gaps` is empty.
- `gaps` lists every missing or withheld step with a stable code and, for a missing id, the span of the
  record that named it.
- `withheld` is a count of withheld steps.

## Semantic diff

`diff` compares the predecessor's source document to this step, never raw text lines. The fields are, in
this order:

| Field | What changed |
| --- | --- |
| `status` | The lifecycle status. |
| `context` | The `Context` (or `Background`) section text. |
| `decision` | The `Decision` section text. |
| `rationale` | The `Rationale` (or `Why`, or `Consequences`) section text. |
| `alternative` | An alternative named `name` was added, removed, or had its rejection changed. |
| `link` | A stable `kind:id` link was added or removed, or its resolution changed. |
| `evidence` | A `kind:value` citation was added or removed, or its status changed. |

An entry is `added`, `removed`, or `changed`, and carries `before`/`after` values when that side exists.
Text sections and alternatives also carry `beforeSpan`/`afterSpan`. Alternative text itself is not
published by the decision contract, so only its name and rejection are compared; a change hidden inside
the alternative's prose is not guessed.

## Public filtering

A story is a public artifact. The story copies only what `publicDecisionOf` publishes:

- id, title, status, date, links, evidence, supersession, and spans are public structure;
- the source value is published only when the record is public and its source is marked `public`;
- a private context, decision, rationale, or alternative rejection is replaced with `[text withheld]`,
  `[text withheld]`, or `[reason withheld]` before it reaches a section or diff;
- a record whose audience the caller does not hold is a `withheld` step with no title, text, source, or
  edges.

A withheld record's id is already published by the successor's `supersedes` list, so naming the step is
not a new disclosure; its content never reaches either format.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, one sentence that says what to write
instead, and the exact input `pos` when one is valid.

| Code | When |
| --- | --- |
| `decision-provenance.version` | `version` is not 1, or the input is not an object. |
| `decision-provenance.unknown-key` | A top-level field version 1 does not name. |
| `decision-provenance.decision` | `decision` is not a non-empty id. |
| `decision-provenance.records` | `records` is not a list of records. |
| `decision-provenance.record` | A record has no non-empty id. |
| `decision-provenance.duplicate-record` | Two records share one id; the second record's span positions it. |
| `decision-provenance.cycle` | The supersession graph has a cycle; the first member's span positions it. |

Missing and withheld steps are not input problems: they are states in the story, reported in `gaps`, so a
reader can see that a source was removed instead of reading a silently shorter history.

## Canonical representation and rendering

`decisionProvenanceStoryJson(story)` writes canonical JSON: object keys sorted at every level, no
insignificant whitespace, and exactly one trailing LF.

`decisionProvenanceStoryHtml(story)` writes one deterministic page. It links each step to its source span
and to its predecessor and successor steps, prints each section and alternative, and lists the semantic
diff. A missing step prints that no record exists; a withheld step prints that the record is withheld.
Text and attributes are escaped. The page carries no script, stylesheet, external resource, or value
outside the public story.

## Fixtures

`test/fixtures/verified-change/decision-provenance-story/` holds the representative cases:

- `records/ADR-0001.md` through `records/ADR-0003.md` — a real three-decision supersession chain with
  changed context, decision, rationale, alternatives, links, and evidence.
- `records/ADR-0004-private.md` — a public record with private text (`public: false`).
- `records/ADR-0005-staff.md` — a staff-only successor that an anonymous caller must not read.
- `expected.json` — the chain, missing, and private cases, their step ids and states, and the codes each
  gap reports.
- `story.json` and `story.html` — the exact bytes of the chain case.
- `missing-story.json` — the exact bytes after `records/ADR-0001.md` is removed.
- `private-story.json` — the exact bytes that keep `private-reason-44` and the staff reason out.

`test/decision-provenance-story-contract.test.ts` checks the fixture records against the decision
contract. `test/decision-provenance-story.test.ts` covers chain traversal, the semantic diff, missing and
withheld states, public filtering, deterministic ordering, and every diagnostic.
`test/verified-change/decision-provenance-story.test.ts` (`acc-030-decision-provenance-story`) compiles
the package into a temporary folder, copies the fixture to a clean project, imports
`decisions/provenance.js`, and compares the JSON and HTML bytes and the observed missing state. An absent
or unexecuted case fails the release gate.

## Conformance

A producer conforms when the story it builds from the fixture records is byte-identical to the checked-in
JSON and HTML, and when removing the oldest record gives a `missing` step with
`decision-provenance.missing` instead of a shorter timeline. A consumer conforms when it reads the JSON,
follows a step to its predecessor, and agrees on the diff without importing the engine. Conformance is
claimed only for the fields the fixtures exercise. Registering this scenario in the release ledger
happens with the release epic, which owns `release/scope.json`; this note and the acceptance test are the
ledger evidence until then.
