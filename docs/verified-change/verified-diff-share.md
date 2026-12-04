# Shareable Verified Semantic Diff

Status: version 1, specified for 0.3.0 (`030-verified-diff-share`, #1547, #1629, #1632, #1637). This note fixes
the public contract; the builder and renderers compile into the package as `dist/diff/verified-share.js`.

A verified change is only shareable when a reader can open one public report and follow each change to its source
and receipt, while seeing what did not change. The report reuses the Verified Change Envelope for the change, its
snapshots, and its evidence, and the Versioned Verification Receipt for the proof. It adds no second change format.

The report is deterministic and offline: the same input gives the same JSON and HTML bytes, with no timestamp, host
name, network read, or local absolute path.

## Version boundary

- `version` is `1`, the only version this release reads and writes. Any other value is refused with
  `verified-diff-share.version`.
- Version 1 owns the field names below. An unknown top-level field is refused with
  `verified-diff-share.unknown-key` instead of being guessed or dropped.
- `id` is derived, never authored. It is the SHA-256 of the canonical report without `id`.
- Additive fields keep version 1. A change to what a field means, to the derivation rule, or to what makes a report
  complete bumps the version.

## Input shape

`createVerifiedDiffShare(input)` accepts:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `change` | yes | A validated `ChangeEnvelope` version 1. Its `base` and `target` name the snapshots. |
| `base` | yes | Actual before content, repository-relative path to text. May omit an unchanged path. |
| `target` | yes | Actual after content, same key rules. |
| `receipts` | yes | Valid `VerificationReceipt` version 1 documents the report may link. |
| `links` | yes | `[{ path, evidence, receipts }]`; the evidence ids and receipt ids that back one changed path. |
| `public` | yes | The snapshot paths a public report may name. Every other path is withheld. |

Every supplied `base` or `target` content is hashed as UTF-8 and must equal the hash the envelope records for that
side. A report is therefore built against the bytes the change attests, never a second copy. A changed path needs
content on every side it exists; a removed path needs before content, an added path after content, and a changed path
both. A supplied path the envelope does not name is refused, so the content maps cannot widen the snapshots.

Every path is relative, uses forward slashes, and has no empty, `.` or `..` segment. `links` names a path once.
`public` names a path once. A link must cite evidence the envelope carries and a receipt the input supplies.

## Output shape

The builder returns exactly one of:

- a `VerifiedDiffShareReport` with every list sorted;
- a list of `{ path, code, message }` problems, and no report.

The report carries `version`, `id`, `source`, `base`, `target`, `complete`, `changes`, `unchanged`, and `withheld`.

- `source` is `{ repository, path? }`. The repository id, commit, and build are public; the envelope's source path is
  included only when it is in `public`.
- `base` and `target` are the envelope's snapshot ids.
- `changes` is sorted by path. Each entry has `path`, `kind` (`added`, `removed`, or `changed`), `source` (the path and,
  for the envelope's own source path, its span), `before` and `after` hashes when that side exists, `sections`,
  `unchangedSections`, `evidence`, `receipts`, `complete`, and `missing`.
- `sections` compares a Markdown file by heading section, in `added`, `removed`, `changed`, `moved` order. Each names the
  heading, its stable id, the 1-based line, and the text on each side. A non-Markdown file has no sections.
- `unchangedSections` lists the headings the target keeps without a change, in document order.
- `unchanged` is sorted by path and records the hash both snapshots agree on. Neither it nor `withheld` names a path
  outside `public`; `withheld` is only a count.
- `complete` is true exactly when every public change resolved every cited evidence and receipt.

A change that cites no evidence, cites an evidence id the envelope does not carry, or cites a receipt the input does
not supply is still reported. It is marked `complete: false` and names what is missing, such as `evidence` or
`receipt:<id>`, so the report never reads as verified when its proof was removed. An evidence reference that is an
absolute path or an `https:` URL with a user name or password is not rendered and makes its change incomplete; a
private page can therefore never leak through an evidence link.

## Canonical representation and rendering

`verifiedDiffShareJson(report)` is the text a producer writes and a consumer hashes: canonical JSON with object keys
sorted at every level, no insignificant whitespace, and exactly one trailing LF.

`verifiedDiffShareHtml(report)` is one deterministic page. It links each change to its source path and line, links each
evidence record to its public reference, links each receipt to its section on the page, lists unchanged paths and
unchanged headings, and prints an incomplete marker for a change whose evidence or receipt is absent. Text and
attributes are escaped. The HTML carries no script, no external resource, and no path outside `public`.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, and one sentence that says what to write instead.

| Code | When |
| --- | --- |
| `verified-diff-share.version` | `version` is not 1, or the input is not an object. |
| `verified-diff-share.unknown-key` | A top-level field version 1 does not name. |
| `verified-diff-share.type` | A field has the wrong JSON type. |
| `verified-diff-share.change` | `change` is not a validated envelope with snapshots, source, and evidence. |
| `verified-diff-share.snapshot` | `base` or `target` is not a map of path to text. |
| `verified-diff-share.invalid-path` | A content, public, or link path is absolute, uses backslashes, escapes with `..`, or names no snapshot path. |
| `verified-diff-share.unexpected-content` | A content path the envelope's snapshots do not name. |
| `verified-diff-share.snapshot-hash` | Supplied content does not hash to the value the envelope records. |
| `verified-diff-share.missing-content` | A changed path has no content on a side it exists. |
| `verified-diff-share.duplicate-path` | `public` names a path twice. |
| `verified-diff-share.duplicate-link` | `links` names a path twice. |
| `verified-diff-share.unknown-evidence` | A link cites an evidence id the envelope does not carry. |
| `verified-diff-share.unknown-receipt` | A link cites a receipt id the input does not supply. |
| `verified-diff-share.receipt` | A supplied receipt is not a valid version 1 receipt. |
| `verified-diff-share.duplicate-receipt` | Two supplied receipts share an id. |

The builder reports every problem it finds before deciding; shape problems stop report building, because a report over
a guessed shape would not be the one a consumer verifies.

## Fixtures

`test/fixtures/verified-change/verified-diff-share/` holds the representative cases:

- `input.json` — one verified change with actual before and after bytes, a valid receipt, one unchanged page, an added
  page, a removed page, a changed non-Markdown asset, and one private changed page.
- `change.canonical.json` — the envelope's canonical bytes for that input.
- `report.json` — the success report, exactly as `verifiedDiffShareJson` writes it.
- `report.html` — the success page, exactly as `verifiedDiffShareHtml` writes it.
- `incomplete.json` and `incomplete.report.json` — the same change with the install page's evidence removed; the report
  stays complete as a document but the change is `complete: false` and `missing` names `evidence`.
- `expected.json` — the pinned envelope, receipt, and report ids, the two report files, and the diagnostics each
  invalid variant must produce.

`test/verified-diff-share-contract.test.ts` checks that the fixture is self-consistent and canonical.
`test/verified-diff-share.test.ts` covers the builder, determinism, private-path filtering, and incompleteness.
`test/verified-change/verified-diff-share.test.ts` (`acc-030-verified-diff-share`) compiles the package and runs the
same fixture through `dist/diff/verified-share.js`. An absent or unexecuted case fails the release gate; this note and
the acceptance test are the ledger evidence until the case is registered in `release/scope.json` with the release cut.
