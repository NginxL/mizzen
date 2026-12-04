# Claim Coverage Map

Status: version 1, specified for 0.3.0 (`030-claim-coverage-map`, #1548, #1630, #1633, #1638). This note fixes the
public contract; the builder compiles into the package as `dist/evidence/coverage.js`, and its types and
`CLAIM_COVERAGE_VERSION` ship from `@velella/mizzen/contracts`.

A documentation claim is only shareable when a reader can see the exact sentence, the source span it occupies, and the
evidence that settles it. The coverage map is that public artifact: one canonical JSON document and one HTML page
built from claims, positioned source references, and the versioned evidence vocabulary. It adds no second evidence
format: every citation is read by `readEvidenceVocabulary`, so a broken citation keeps the state and reason that
vocabulary assigned it.

The map is deterministic and offline. The same input gives the same JSON and HTML bytes, with no clock, network read,
environment value, or local absolute path deciding anything.

## Version boundary

- `CLAIM_COVERAGE_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 owns the field names below. A top-level field version 1 does not name is refused with
  `claim-coverage.unknown-key` instead of being guessed or dropped.
- The evidence it reads is `EVIDENCE_VOCABULARY_VERSION` 1. A future vocabulary version is a new map version; the
  builder never invents a state the vocabulary does not name.
- An additive field keeps version 1. A change to what `covered` means, to the coverage formula, or to an existing
  field bumps the version.

## Input shape

`createClaimCoverage(input)` accepts:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `snapshot` | yes | The snapshot id the claims and evidence are read against, non-empty. |
| `asOf` | yes | A fixed `YYYY-MM-DD` day; the clock is never read. |
| `maxAgeDays` | yes | Whole days an evidence entry stays fresh; zero or more. |
| `public` | yes | The claim ids a public artifact may name. Every other claim is withheld. |
| `claims` | yes | `[{ id, statement, span, citations? }]`; one claim per id. |
| `evidence` | yes | `EvidenceEntryInput[]`, exactly as the versioned evidence vocabulary reads them. |

`span` is a `SourcePos`: a repository-relative `file` with forward slashes and 1-based inclusive lines and columns.
`endLine` is never before `line`, and on one line `endColumn` is never before `column`. A span that is absolute, uses
backslashes, or escapes with `..` is refused with `claim-coverage.span`.

`citations` names evidence ids. An id with no entry is still a citation; the vocabulary reports it `missing`, so the
map records a broken citation instead of dropping it. A citation repeated in one claim is written once.

## Output shape

The builder returns exactly one of:

- a `ClaimCoverageReport` with every list sorted;
- a list of `{ path, code, message, pos? }` problems, and no report.

The report carries `version`, `format` (`"mizzen-claim-coverage-map"`), `snapshot`, `counts`, `claims`, and `withheld`.

- `claims` is the public claims sorted by id. Each entry has `id`, `statement`, `span`, `status`, and `citations`.
- `citations` is sorted by evidence id. Each has `id`, the vocabulary `state` (`verified`, `stale`, `missing`,
  `unknown`, or `invalid`), `resolved`, the vocabulary `reason`, the credential-free `https:` evidence `source` when it
  is public, and the evidence `snapshot` id when the record has one.
- `status` is `covered` exactly when at least one citation has `resolved: true`. Every other public claim is `unknown`.
- `counts` has `claims`, `covered`, `unknown`, `uncited` (no citation at all), `broken` (citations, none verified), and
  `percent` (covered share of public claims with two decimals, or `null` when no claim is public).
- `withheld` is the number of claims left out because their ids are not in `public`. A withheld claim's statement,
  span, and citations never appear in the JSON or HTML.

A citation is `resolved` only when its record's state is `verified`. A `stale`, `missing`, `unknown`, or `invalid`
record never raises coverage, and a claim whose only citations are broken stays `unknown`. An uncited claim stays
`unknown` as well, so the map can never read unknown as covered.

## Public filtering

Only claim ids named in `public` are rendered. The report counts the rest, and the HTML prints that count. Evidence that
is not cited by a public claim is not printed, even when the input carries it. A citation's source is published only
when it is a credential-free `https:` URL; any other origin is omitted rather than leaking a local path.

## Canonical representation and rendering

`claimCoverageJson(report)` writes canonical JSON: object keys sorted at every level, no insignificant whitespace, and
exactly one trailing LF.

`claimCoverageHtml(report)` writes one deterministic page. It prints the coverage percentage and counts, then one
article per public claim with its status, statement, a link to `file#line` and the readable span, and every citation
with its state and reason. Text and attributes are escaped. The page carries no script, no stylesheet, no external
resource, and no value outside the public report.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, one sentence that says what to write instead, and
the exact input `span` when one is valid.

| Code | When |
| --- | --- |
| `claim-coverage.version` | `version` is not 1, or the input is not an object. |
| `claim-coverage.unknown-key` | A top-level field version 1 does not name. |
| `claim-coverage.type` | `snapshot`, `asOf`, `maxAgeDays`, `public`, `claims`, or `evidence` has the wrong shape. |
| `claim-coverage.snapshot` | `snapshot` is empty. |
| `claim-coverage.as-of` | `asOf` is not a single `YYYY-MM-DD` day. |
| `claim-coverage.max-age` | `maxAgeDays` is not a non-negative whole number. |
| `claim-coverage.claim` | A claim has an empty id or statement. |
| `claim-coverage.span` | A claim span is not a repository-relative position. |
| `claim-coverage.citation` | `citations` is not a list of non-empty evidence ids. |
| `claim-coverage.duplicate-claim` | Two claims share one id. |
| `claim-coverage.duplicate-public` | `public` names one id twice. |
| `claim-coverage.unknown-public` | `public` names an id no claim has. |
| `claim-coverage.evidence` | An evidence entry is not an `EvidenceEntryInput`. |

Every problem is reported before a report is built, because a report over a guessed shape would not be the one a
consumer reads.

## Determinism

Claims are sorted by id, citations by evidence id, and problems by path then code. The coverage formula is integer
arithmetic rounded to two decimals, so reversing the input arrays gives the same bytes. No timestamp, host name, or
absolute folder is written.

## Fixture and expected results

`test/fixtures/verified-change/claim-coverage-map/` holds the representative cases:

- `input.json` — one public claim with a verified citation, one public claim whose only citation names another
  snapshot, one uncited public claim, and one private claim. Coverage is one of three public claims (`33.33`).
- `duplicate-claim-input.json` — two claims share an id; the second span positions
  `claim-coverage.duplicate-claim`.
- `unknown-public-input.json` — `public` names a claim that does not exist; `claim-coverage.unknown-public`.
- `expected.json` — the pinned counts, per-claim statuses, diagnostic codes, and positions.

`test/claim-coverage-map-spec.test.ts` checks the fixture against the contract. `test/claim-coverage-map.test.ts`
covers the builder, the coverage rule, deterministic ordering, public filtering, and every diagnostic.
`test/verified-change/claim-coverage-map.test.ts` is case `acc-030-claim-coverage-map`: it compiles the package into a
temporary folder, copies the fixture to a clean project, imports `evidence/coverage.js`, and compares the JSON and HTML
bytes and the observed diagnostic. An absent or unexecuted case fails the release gate.

## Conformance

A producer conforms when the map it builds from the fixture is byte-identical to the checked-in JSON and HTML, and when
the duplicate-claim fixture gives the same positioned diagnostic. A consumer conforms when it reads the JSON, follows
the public claim to its source span, and agrees on the covered count without importing the engine. Conformance is
claimed only for the fields the fixtures exercise.

Registering this scenario in `release/scope.json` happens with the release epic, which owns the ledger; this note and
the installed acceptance case are the ledger evidence until then.
