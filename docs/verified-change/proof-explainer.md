# Public Proof Explainer

Status: version 1, specified for 0.3.0 (`030-proof-explainer`, #1665, #1670, #1672). This note fixes the public
contract; the builder compiles into the package as `dist/verification/explainer.js`, and its types and
`PROOF_EXPLAINER_VERSION` ship from `@velella/mizzen/contracts`.

A verification receipt records what ran, but a reader still has to be told what that means. The proof explainer turns
one versioned receipt, a list of human assertions, and a list of explicit limitations into one shareable explanation:
what the receipt backs, what it fails, what it never ran, what it has no record of, and what the author does not know.
Every claim is bounded by the evidence: a passed receipt check proves the assertion it backs, and nothing else.

Building is deterministic and offline. The same input gives the same JSON and Markdown bytes, with no clock, network
read, environment value, or local absolute path deciding anything. Assertions, limitations, and claims are sorted by
id, so the caller's order never reaches the output.

## Version boundary

- `PROOF_EXPLAINER_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 owns the field names below. A top-level field version 1 does not name is refused with
  `proof-explainer.unknown-key` instead of being guessed or dropped.
- It reads a `VerificationReceipt` format 1 through `readVerificationReceipt`, so a receipt that does not read, is
  unsorted, or does not hash to its own id backs no claim. The explainer cites the recorded check statuses; it never
  reruns a check and never rehashes an artifact.
- An additive field keeps version 1. A change to what `proved` means, to how a missing or unexecuted check is
  reported, or to an existing field bumps the version.

The contract types live in `src/contracts/proof-explainer.ts` and are type-only. The package entry stays `version`
only and the public subpaths stay `.`, `./contracts`, `./reports`, and `./package.json`. A consumer imports the
compiled module from the installed package, as the acceptance test does:

```ts
import { createProofExplainer, proofExplainerJson, proofExplainerMarkdown } from "./node_modules/@velella/mizzen/dist/verification/explainer.js";
```

## Input shape

`createProofExplainer(input)` accepts:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `receipt` | yes | One versioned verification receipt; it must read and hash to its own id. |
| `public` | yes | The assertion and limitation ids a public explanation may name. Every other id is withheld. |
| `assertions` | yes | `[{ id, statement, check? }]`; one assertion per id. |
| `limitations` | yes | `[{ id, statement, needs? }]`; one limitation per id. |

An assertion id and a limitation id share one namespace and cannot collide, because `public` names both by id.
`statement` is the author's sentence and must be non-empty. `check` is a receipt check id; an assertion may name a
check the receipt does not record, and that absence is reported rather than refused. `needs` says what would settle a
limitation, in the author's words.

## Status derivation

A claim's status is derived, never declared:

| Status | When |
| --- | --- |
| `proved` | the assertion names a check the receipt records as `passed`. |
| `failed` | the assertion names a check the receipt records as `failed`. |
| `unexecuted` | the assertion names a check the receipt records as `skipped` or `unrun`; `observed` keeps which. |
| `missing` | the assertion names no check, or names one the receipt does not record. |

No other state upgrades a claim. A receipt check that passed is the only evidence that proves an assertion; a
limitation is never derived and no absent evidence closes it. A receipt whose id does not match its body stops the
build with `proof-explainer.receipt`, so a stale or edited receipt cannot prove anything.

## Output shape

The builder returns exactly one of:

- a `ProofExplainer` with every list sorted;
- a list of `{ path, code, message }` problems, and no explainer.

The explainer carries `version`, `format` (`"mizzen-proof-explainer"`), `receipt`, `claims`, `limitations`, and
`counts`.

- `receipt` has the receipt `id`, its `subject` (`kind`, `id`, `snapshot`), and `checks`: how many recorded checks
  passed out of every recorded check. No proof reference, artifact path, command, or raw output is copied.
- `claims` is the public assertions sorted by id. Each has `id`, `statement`, `status`, the declared `check` when
  there is one, `observed` (the recorded receipt status) when the receipt records it, and one fixed `reason`.
- `limitations` is the public explicit limitations sorted by id, each with `id`, `statement`, and `needs` when the
  author named it. A limitation has no derived status: its presence is the statement that it is open.
- `counts` has `claims`, `proved`, `failed`, `missing`, `unexecuted`, `limitations`, `withheldClaims`, and
  `withheldLimitations`.

The fixed reasons are:

| Status | Reason |
| --- | --- |
| `proved` | `The receipt records check <id> as passed.` |
| `failed` | `The receipt records check <id> as failed; the assertion is not proved.` |
| `unexecuted` | `The receipt records check <id> as <skipped or unrun>; the assertion is unexecuted.` |
| `missing` | `The assertion names no receipt check, so nothing backs it.` or `The receipt records no check <id>, so the assertion is missing.` |

## Public filtering

Only assertion and limitation ids named in `public` are rendered. Everything else is counted in `withheldClaims` and
`withheldLimitations`, and the Markdown prints those counts. A withheld statement, check id, or `needs` value never
reaches the JSON or the Markdown. `public` must name a declared id, and may not repeat one, so a caller cannot ask for
metadata the input does not declare.

The receipt identity is always published: it is the evidence the public claims cite. A receipt whose subject names a
private proposal therefore makes that subject visible; the caller chooses the receipt to explain.

## Canonical representation and rendering

`proofExplainerJson(explainer)` writes canonical JSON: object keys sorted at every level, no insignificant whitespace,
and exactly one trailing LF.

`proofExplainerMarkdown(explainer)` writes one deterministic page: a header, the receipt subject and id, the claim
totals, the withheld totals, one section per public claim with its status and reason, and one section per public
limitation. The Markdown carries no HTML, script, stylesheet, or external resource, and no value outside the explainer.
It is generated from the same explainer object as the JSON, so the written and machine-readable results agree on every
claim id, status, and limitation.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, and one sentence that says what to write instead.
They are sorted by path, then code, then message.

| Code | When |
| --- | --- |
| `proof-explainer.version` | `version` is not 1, or the input is not an object. |
| `proof-explainer.unknown-key` | A top-level field version 1 does not name. |
| `proof-explainer.type` | `public`, `assertions`, or `limitations` has the wrong shape, or a `public` entry is not a non-empty string. |
| `proof-explainer.assertion` | An assertion is not an object, or its `id`, `statement`, or `check` is empty or not a string. |
| `proof-explainer.limitation` | A limitation is not an object, or its `id`, `statement`, or `needs` is empty or not a string. |
| `proof-explainer.duplicate-id` | Two assertions or limitations share one id. |
| `proof-explainer.duplicate-public` | `public` names one id twice. |
| `proof-explainer.unknown-public` | `public` names an id no assertion or limitation has. |
| `proof-explainer.receipt` | The receipt is not a readable, self-consistent version-1 receipt. |

Every problem is reported before an explainer is built, because an explanation over a guessed shape would not be the
one a consumer reads. A malformed receipt yields one problem at `/receipt`; it is not explained as if it were valid.

## Fixture and expected results

`test/fixtures/verified-change/proof-explainer/` holds the representative cases:

- `input.json` — one receipt whose `check-tests` passed, `check-windows` failed, and `check-bundle` was skipped. Five
  public assertions exercise `proved`, `failed`, `unexecuted`, an absent check id, and an assertion with no check. One
  private assertion and one private limitation must never reach either rendering; `node-22` is the public limitation.
- `explainer.json` — the canonical public JSON.
- `explainer.md` — the public Markdown page.
- `expected.json` — the pinned counts, per-claim statuses and observed check statuses, the public limitation, the
  withheld totals, and the diagnostic codes and pointers for the failure cases.
- `invalid-receipt-input.json` — the receipt id no longer matches its body; `proof-explainer.receipt` at `/receipt`.
- `unknown-public-input.json` — `public` names an assertion that does not exist; `proof-explainer.unknown-public` at
  `/public/6`.
- `duplicate-id-input.json` — a limitation reuses an assertion id; `proof-explainer.duplicate-id` at
  `/limitations/0/id`.

`test/proof-explainer-spec.test.ts` checks the fixtures against this contract without calling the builder.
`test/proof-explainer.test.ts` covers the builder, the passed-check-only rule, missing and unexecuted checks, public
filtering, deterministic ordering, both renderings, and every diagnostic.
`test/verified-change/proof-explainer.test.ts` is case `acc-030-proof-explainer`: it compiles the package into a
temporary folder, copies the fixtures to a clean project, imports `verification/explainer.js`, and compares the
checked-in JSON and Markdown bytes and the positioned diagnostics. A missing or unexecuted check keeps the explanation
from claiming it, so an absent or unexecuted case fails the release gate.

Registering this scenario in `release/scope.json` happens with the release epic, which owns the ledger; this note and
the installed acceptance case are the ledger evidence until then.
