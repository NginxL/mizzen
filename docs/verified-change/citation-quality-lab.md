# Citation Quality Lab

Status: version 1, specified for 0.3.0 (`030-citation-quality-lab`, #1554, #1649, #1654, #1656). This note fixes the
public contract; the evaluator compiles into the package as `dist/evals/citation-quality.js`, and its types and
`CITATION_QUALITY_VERSION` ship from `@velella/mizzen/contracts`.

An externally supplied answer is only worth trusting when each sentence it asserts points at a block of evidence that a
reader can open, at the snapshot the report is read against, and when the quoted words actually occur there. The lab is
that public artifact: it scores answers claim by claim against snapshot-bound block evidence, keeps an explicit unknown
visible instead of counting it as proved, and writes one canonical JSON document and one HTML page. A plausible
sentence with a stale or missing citation is refused, so the score cannot be raised by a citation that does not
resolve.

The lab is deterministic and offline. Answers come from a checked-in fixture that stands in for a provider; the
evaluator never calls a network, reads a clock or environment value, or writes an absolute local path. The same fixture
reproduces the same JSON and HTML bytes.

## Version boundary

- `CITATION_QUALITY_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 owns the field names below. A top-level field version 1 does not name is refused with
  `citation-quality.unknown-key` instead of being guessed or dropped.
- A citation resolves only when its block's snapshot equals the report snapshot and the quote occurs in the block text.
  Version 1 has no range, ancestry, or fuzzy-match rule; a future rule is a new version.
- An additive field keeps version 1. A change to what `supported`, `invalid`, or `resolved` means, or to an existing
  field, bumps the version.

The contract types live in `src/contracts/citation-quality.ts` and are type-only. The implementation lives in
`src/evals/citation-quality.ts`, so the package entry stays `version` only and the public subpaths stay `.`,
`./contracts`, `./reports`, and `./package.json`. A consumer imports the compiled module from the installed package, as
the acceptance test does:

```ts
import {
  createCitationQualityReport,
  citationQualityHtml,
  citationQualityJson,
} from "./node_modules/@velella/mizzen/dist/evals/citation-quality.js";
```

## Input shape

`createCitationQualityReport(input)` accepts:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `snapshot` | yes | The snapshot id every block is compared against, non-empty. |
| `public` | yes | The answer ids a public artifact may name. Every other answer is withheld. |
| `blocks` | yes | `[{ id, snapshot, source, text }]`; one block per id. |
| `answers` | yes | `[{ id, question, claims }]`; one answer per id. |

`source` is a `SourcePos`: a repository-relative `file` with forward slashes and 1-based inclusive lines and columns.
`endLine` is never before `line`, and on one line `endColumn` is never before `column`. A span that is absolute, uses
backslashes, or escapes with `..` is refused with `citation-quality.source`.

A block's `snapshot` binds its text to one tree. A block recorded at another snapshot is `stale`: its text is shown
with the citation, but it cannot support a claim. A block no input declares is `missing`.

A claim is `[{ id, text, source, citations, unknown? }]`:

- `id` is stable and unique inside one answer.
- `text` is the asserted sentence, non-empty.
- `source` is the exact place the sentence appears in the supplied answer.
- `citations` is `[{ block, quote }]`; `block` names a declared block and `quote` is the non-empty excerpt to find in
  that block's text. An empty `citations` list is allowed.
- `unknown` is an optional non-empty sentence stating why the answer cannot settle the claim. It is refused together
  with a citation: a claim either cites evidence or says what it does not know.

## Output shape

The evaluator returns exactly one of:

- a `CitationQualityReport` with every list sorted;
- a list of `{ path, code, message, pos? }` problems, and no report.

The report carries `version`, `format` (`"mizzen-citation-quality"`), `snapshot`, `counts`, `score`, `answers`, and
`withheld`.

- `answers` is the public answers sorted by id. Each answer has its `id`, `question`, claims sorted by id, `counts`, and
  `score`.
- Each claim has `id`, `text`, `source`, `status`, `citations` sorted by block then quote, and `unknown` exactly when it
  is stated.
- Each citation has `block`, `quote`, `state`, `resolved`, and `reason`.

A claim's status follows from its citations and its unknown:

| Status | When |
| --- | --- |
| `supported` | It has at least one citation and every citation resolved. |
| `invalid` | At least one citation is stale, missing, or its quote does not occur in the block. One bad citation rejects the claim even when another resolves. |
| `uncited` | It has no citation and no stated unknown. |
| `unknown` | It states an explicit unknown and cites nothing. An unknown is not supported. |

A citation's `state` is `verified` when the block is declared at the report snapshot, `stale` when it is declared at
another snapshot, and `missing` when no block has that id. `resolved` is true only for a `verified` block whose text
contains the quote. The stale and missing text is kept as written, never re-pointed at a guessed block.

`score` is `{ supported, claims, percent }`: the supported claims over every public claim, with `percent` rounded to the
nearest whole number and zero when there are no claims. Each answer carries its own score, so a strong answer never
hides a weak one in the total.

`counts` has `answers`, `claims`, `supported`, `uncited`, `unknown`, `invalid`, and `withheld`. `withheld` counts answers
left out because their ids are not in `public`; it is repeated at the top level for a reader that only reads the tail.

## Public filtering

Only answer ids named in `public` are rendered. The report counts the rest, and the HTML prints that count. A withheld
answer's question, claims, texts, sources, citations, and unknown never appear in the JSON or HTML. A block that no
public claim cites is not printed, even when the input carries it. Where a citation names a public block, the block id,
quote, state, and reason are published; no other block text is copied into the report.

## Canonical representation and rendering

`citationQualityJson(report)` writes canonical JSON: object keys sorted at every level, no insignificant whitespace,
and exactly one trailing LF.

`citationQualityHtml(report)` writes one deterministic page. It prints the snapshot, the counts, and the score, then one
answer per public answer with its score, then one article per claim with its status, its text, a link to
`source#line`, its unknown when stated, and every citation's block, state, resolution, and reason. Text and attributes
are escaped. The page carries no script, no stylesheet, no external resource, and no value outside the public report.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, one sentence that says what to write instead, and
the exact input `source` when one is valid.

| Code | When |
| --- | --- |
| `citation-quality.version` | `version` is not 1, or the input is not an object. |
| `citation-quality.unknown-key` | A top-level field version 1 does not name. |
| `citation-quality.type` | `snapshot`, `public`, `blocks`, or `answers` has the wrong shape. |
| `citation-quality.snapshot` | `snapshot` is empty. |
| `citation-quality.block` | A block is not an object, or its id is empty, or its snapshot is empty, or its text is not a string. |
| `citation-quality.source` | A block or claim source is not a repository-relative position. |
| `citation-quality.answer` | An answer is not an object, or its id is empty, or its question is empty, or its claims are not a list. |
| `citation-quality.claim` | A claim is not an object, or its id or text is empty, or its citations are not a list. |
| `citation-quality.citation` | A citation is not an object, or its block or quote is empty. |
| `citation-quality.unknown` | An unknown is empty, or a claim states an unknown and also cites a block. |
| `citation-quality.duplicate-block` | Two blocks share one id. |
| `citation-quality.duplicate-answer` | Two answers share one id; the second answer's first claim positions it. |
| `citation-quality.duplicate-claim` | Two claims inside one answer share one id. |
| `citation-quality.duplicate-public` | `public` names one id twice. |
| `citation-quality.unknown-public` | `public` names an answer id no answer has. |

Every problem is reported before a report is built, because a report over a guessed shape would not be the one a
consumer reads. Problems are sorted by path, then code, then message.

## Determinism

Answers and claims are sorted by id, citations by block then quote, and problems by path then code. Equal input gives
equal bytes whatever order the answer, claim, and citation arrays were written in. No timestamp, host name, or absolute
folder is written.

## Fixture and expected results

`test/fixtures/verified-change/citation-quality-lab/` holds the representative cases:

- `input.json` — snapshot `snap-7`, two public answers and one withheld. `answer-api` has a stale citation and a quote
  that does not occur, so two claims are `invalid` and one is `supported`. `answer-install` has two supported claims,
  one uncited claim, and one explicit unknown. The report is three supported, two invalid, one uncited, one unknown,
  and 43 percent.
- `bad-citation-input.json` — snapshot `snap-9`; a plausible answer cites a block recorded at `snap-8` and a block that
  does not exist. The answer is rejected at zero percent.
- `duplicate-answer-input.json` — two answers share one id; the second answer's first claim positions
  `citation-quality.duplicate-answer`.
- `unknown-public-input.json` — `public` names an answer that does not exist; `citation-quality.unknown-public`.
- `expected.json` — the pinned per-answer and per-claim statuses, citation states, scores, counts, diagnostic codes, and
  positions.
- `report.json` and `report.html` — the canonical bytes for `input.json`.

`test/citation-quality-spec.test.ts` checks the fixtures against the contract without calling the implementation.
`test/citation-quality.test.ts` covers the evaluator, the resolve-only-on-verified rule, public filtering,
deterministic ordering, and every diagnostic. `test/verified-change/citation-quality-lab.test.ts` is case
`acc-030-citation-quality-lab`: it compiles the package into a temporary folder, copies the fixture to a clean project,
imports `evals/citation-quality.js`, compares the checked-in JSON and HTML bytes, rejects the plausible bad-citation
answer, and reads the positioned diagnostic. An absent or unexecuted case fails the release gate.

## Conformance

A producer conforms when the report it builds from the fixture is byte-identical to the checked-in JSON and HTML, and
when the duplicate-answer fixture gives the same positioned diagnostic. A consumer conforms when it reads the JSON,
follows each claim to its source and citations, and agrees on the per-claim statuses and scores without importing the
engine. Conformance is claimed only for the fields the fixtures exercise.

Registering this scenario in `release/scope.json` happens with the release epic, which owns the ledger; this note and
the installed acceptance case are the ledger evidence until then.
