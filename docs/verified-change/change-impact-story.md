# Change impact story

Status: version 1, specified for 0.3.0 (`030-change-impact-story`, #1552, #1644, #1647, #1652). This note fixes the
public contract; the builder compiles into the package as `dist/propagation/impact-story.js`, the diff adapter as
`dist/diff/impact.js`, and the types ship from `@velella/mizzen/contracts` with `CHANGE_IMPACT_STORY_VERSION`.

A change story is only trustworthy when a reader can see what the change was expected to reach, what the recorded
build actually changed, and where the two disagree. The story is that public artifact: one canonical JSON document and
one HTML page built from a parsed `ChangeEnvelope`, declared predictions, recorded observations, and the versioned
evidence vocabulary.

The story invents no impact. A public impact node exists only where a prediction and an observation name the same
`kind` and `target`, and the node carries the observation's changed source span. A prediction with no observation is
listed as `unmatched`; an observation with no public prediction is listed as a `difference`. Neither is silently
dropped.

Building is deterministic and offline: the same input gives the same JSON and HTML bytes, with no clock, network read,
environment value, or absolute path deciding anything.

## Version boundary

- `CHANGE_IMPACT_STORY_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 owns the field names below. A top-level field version 1 does not name is refused with
  `change-impact-story.unknown-key` instead of being guessed or dropped.
- The evidence it reads is `EVIDENCE_VOCABULARY_VERSION` 1 and the change is the `ChangeEnvelope` version 1.
- An additive field keeps version 1. A change to what `confirmed` means, to how a prediction matches an observation,
  or to an existing field bumps the version.

The contract types live in `src/contracts/change-impact-story.ts` and are type-only. The package entry stays `version`
only and the public subpaths stay `.`, `./contracts`, `./reports`, and `./package.json`. A consumer imports the
compiled modules from the installed package, as the acceptance test does:

```ts
import { createChangeImpactStory, changeImpactStoryJson, changeImpactStoryHtml } from "./node_modules/@velella/mizzen/dist/propagation/impact-story.js";
import { impactObservationsOf } from "./node_modules/@velella/mizzen/dist/diff/impact.js";
```

## Input shape

`createChangeImpactStory(input)` accepts:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `change` | yes | A parsed `ChangeEnvelope`; the story never re-derives its id. |
| `asOf` | yes | A fixed `YYYY-MM-DD` day; the clock is never read. |
| `maxAgeDays` | yes | Whole days an evidence entry stays fresh; zero or more. |
| `public` | yes | The prediction ids a public artifact may name. Every other prediction is withheld. |
| `predictions` | yes | `[{ id, kind, target, reason, evidence }]`; at least one evidence id per prediction. |
| `observations` | yes | `[{ kind, target, change, span? }]`, produced by `impactObservationsOf` or another recorded output. |
| `evidence` | yes | `EvidenceEntryInput[]`, exactly as the versioned evidence vocabulary reads them. |

`kind` is `page`, `section`, `symbol`, `record`, or `consumer`. A `target` is a page source path, a block id, an
exported symbol name, a record id, or a consumer id. For `page`, `section`, `symbol`, and `record`, the prediction
target must appear in the envelope's matching `scope` list (`pages`, `blocks`, `symbols`, `records`); a consumer is
not a repository reference, so the envelope cannot scope it and only a recorded observation makes a consumer impact
public.

`evidence` names ids the envelope declares. Every citation is then read by the evidence vocabulary against the
envelope's target snapshot, so an evidence id that no entry supplies is reported `missing`, never assumed.

`span` is a `{ file, startLine, endLine }` range: a repository-relative file with forward slashes and 1-based inclusive
lines. A span that is absolute, uses backslashes, escapes with `..`, or ends before it starts is refused with
`change-impact-story.span`.

`impactObservationsOf(diff)` maps a `SiteDiff` to observations: one `page` per added, removed, moved, or changed page
(target is the page source); one `section` per changed block that has an id (target is the block id, span is the
changed side); and one `record` per added, removed, or changed record (target is the record id). Blocks without an id
cannot be predicted stably and stay covered by their page observation.

## Output shape

The builder returns exactly one of:

- a `ChangeImpactStory` with every list sorted;
- a list of `{ path, code, message, pos? }` problems, and no story.

The story carries `version`, `format` (`"mizzen-change-impact-story"`), `change`, `counts`, `impacts`, `unmatched`, and
`differences`.

- `change` repeats the envelope id, its `source` (repository, path, optional span), and the `base` and `target`
  snapshot ids.
- `impacts` holds matched public predictions sorted by kind then target. Each node has `kind`, `target`, `status`,
  `reason`, `evidence`, `change`, and the observation's `span` when it has one.
- `status` is `confirmed` exactly when at least one cited evidence record is `verified`. It is `unverified` for
  `stale`, `missing`, `unknown`, and `invalid`.
- `unmatched` holds public predictions no observation named, sorted by prediction id. The prediction's reason and
  evidence stay visible so a reader can judge the miss.
- `differences` holds observations no public prediction named, sorted by kind, target, then change. The fixed reason
  says the recorded output names the target and no public prediction does.
- `counts` has `predictions` (public), `confirmed`, `unverified`, `unmatched`, `differences`, `observed` (every
  observation), and `withheld` (predictions left out because their ids are not public).

A matched node is never created from the prediction alone, and a difference is never folded into an impact. A skipped
test, a failed run, a stale benchmark, a missing id, and another snapshot all leave a node `unverified`.

## Public filtering

Only prediction ids named in `public` are rendered. The report counts the rest, and the HTML prints that count. An
observation matched to a withheld prediction is not published as a difference either, so a private target cannot leak
through the comparison. Evidence that no public prediction cites is not printed. A citation's source is published only
when it is a credential-free `https:` URL; any other origin is omitted rather than leaking a local path.

## Canonical representation and rendering

`changeImpactStoryJson(story)` writes canonical JSON: object keys sorted at every level, no insignificant whitespace,
and exactly one trailing LF.

`changeImpactStoryHtml(story)` writes one deterministic page. It prints the change id, the snapshot ids, the counts,
then the impacts, unmatched predictions, and differences, with a link to each changed span. Text and attributes are
escaped. The page carries no script, no stylesheet, no external resource, and no value outside the public story.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, one sentence that says what to write instead, and
the exact input `source` when one is valid.

| Code | When |
| --- | --- |
| `change-impact-story.version` | `version` is not 1, or the input is not an object. |
| `change-impact-story.unknown-key` | A top-level field version 1 does not name. |
| `change-impact-story.change` | `change` is not a parsed envelope with an id, source, snapshots, scope, and evidence. |
| `change-impact-story.as-of` | `asOf` is not a single `YYYY-MM-DD` day. |
| `change-impact-story.max-age` | `maxAgeDays` is not a non-negative whole number. |
| `change-impact-story.type` | `public`, `predictions`, `observations`, or `evidence` has the wrong shape. |
| `change-impact-story.prediction` | A prediction lacks a non-empty id, kind, target, reason, or evidence list. |
| `change-impact-story.duplicate-prediction` | Two predictions share an id or a kind and target. |
| `change-impact-story.unknown-evidence` | A prediction cites an id the envelope does not declare. |
| `change-impact-story.out-of-scope` | A page, section, symbol, or record prediction names a target outside the envelope scope. |
| `change-impact-story.duplicate-public` | `public` names one prediction id twice. |
| `change-impact-story.unknown-public` | `public` names a prediction id the input does not declare. |
| `change-impact-story.observation` | An observation lacks a non-empty target or a known kind or change. |
| `change-impact-story.duplicate-observation` | Two observations share a kind and target. |
| `change-impact-story.span` | A source or observation span is not a repository-relative inclusive line range. |
| `change-impact-story.evidence` | An evidence entry is not an `EvidenceEntryInput`. |

Every problem is reported before a story is built, because a story over a guessed shape would not be the one a consumer
reads. Problems are sorted by path, then code, then message.

## Fixture and expected results

`test/fixtures/verified-change/change-impact-story/` holds the representative cases:

- `input.json` — a controlled API change to `src/surface.ts` declaring the `api:greet` symbol, the
  `api/greet` page, and the `greet` section. Four predictions are declared and three are public: the changed section
  is confirmed by a passed test, the API page is unverified because its benchmark is stale, and a consumer impact is
  unmatched. One prediction is withheld. The observations also name the `api/greet` page and an unpredicted
  `changelog` record, so the story publishes a matched page impact, an unmatched prediction, and two differences.
- `story.json` — the canonical public JSON.
- `story.html` — the canonical public HTML page.
- `expected.json` — the pinned counts, per-node statuses, unmatched and difference lists, and the withheld target that
  must not appear.
- `invalid-input.json` — an out-of-scope prediction, a repeated kind and target, and an observation span that ends
  before it starts; the positioned diagnostics.

`test/change-impact-story-spec.test.ts` checks the fixtures against the contract without calling the implementation.
`test/change-impact-story.test.ts` covers the builder, the confirmed-only-on-verified rule, public filtering, the
controlled API change through `impactObservationsOf`, deterministic ordering, and every diagnostic.
`test/verified-change/change-impact-story.test.ts` is case `acc-030-change-impact-story`: it compiles the package into
a temporary folder, copies the fixtures to a clean project, imports the compiled modules, and compares the checked-in
JSON and HTML bytes and the positioned diagnostics. An absent or unexecuted case fails the release gate.

Registering this scenario in `release/scope.json` happens with the release epic, which owns the ledger; this note and
the installed acceptance case are the ledger evidence until then.
