# Shareable Change Proof Card

Status: version 1, specified for 0.3.0 (`030-change-proof-card`, #1628, #1631, #1636). This note fixes
the public contract; the card builder compiles into the package as `dist/social/proof-card.js`, and its
types and `CHANGE_PROOF_CARD_VERSION` ship from `@velella/mizzen/contracts`.

A change is only shareable when a reader can see what changed and whether a receipt proved it, without
the reader holding the producer's state. The proof card is that public artifact: one canonical JSON
document and one SVG picture built from an already-validated ChangeEnvelope and a versioned
verification proof that stands as its receipt. It reuses the Verified Change Envelope for identity and
scope and the verification proof for the result, so the card adds no second vocabulary.

Building is local and deterministic. No clock, network, environment, or file read decides a value, and
the same envelope and receipt give the same JSON and SVG bytes in any input order.

## Version boundary

- `CHANGE_PROOF_CARD_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- The card writes ChangeEnvelope version 1 and reads verification proof version 2. A future envelope or
  proof version is a new card version; the builder never guesses a field it does not know.
- An added card field is an additive change. Removing a field, or changing what `verified` or a
  snapshot count means, bumps the card version.
- A receipt that cannot be read as a version 2 proof is not a receipt; the card is refused with a
  positioned problem instead of publishing an unverified badge over an unknown result.

## Input shape

`proofCardOf(input)` takes a parsed change and its parsed receipt:

| Field | Required | Meaning |
| --- | --- | --- |
| `envelope` | yes | A validated `ChangeEnvelope`: repository identity, source path, base and target snapshots, scope, evidence, and acceptance. |
| `receipt` | yes | A version 2 `VerificationProof` whose proof hash matches its content. |
| `link` | yes | A public `https` URL or a site-relative path where a reader finds the receipt. |

The builder does not parse untrusted JSON itself. A producer parses the envelope with
`parseChangeEnvelope` and the receipt with `parseVerificationProof` first, so a malformed artifact keeps
its own contract's positioned diagnostic.

## Output shape

`proofCardOf` returns one `ChangeProofCard`:

| Field | Meaning |
| --- | --- |
| `version` | `1`. |
| `format` | `"mizzen-change-proof-card"`. |
| `change.id` | The envelope id. |
| `change.repository` | `{ id, commit, build }`: the pinned repository. |
| `change.base` | `{ id, files }`: the snapshot id and how many files it covers. |
| `change.target` | `{ id, files }`: the snapshot id and how many files it covers. |
| `change.scope` | `{ pages, blocks, symbols, records, files }`; the first four are sorted public references, `files` is a count. |
| `verification.status` | `verified` exactly when `verification.problems` is empty. |
| `verification.verdict` | The receipt's verdict: `proved`, `incomplete`, or `failed`. |
| `verification.checks` | `{ passed, total }`, counted from the receipt's checks. |
| `verification.problems` | Every reason the receipt does not prove this change, each with a JSON Pointer, a stable code, and one sentence. |
| `receipts` | Each receipt's proof hash, its public link when one was supplied, and its status. |
| `problems` | Publication problems, such as a link that was omitted; they do not change `verification.status`. |

`changeProofCardJson(card)` writes canonical JSON: object keys sorted at every level and one trailing
LF. `changeProofCardSvg(card)` writes a fixed 1200 by 630 SVG with no external image, font, script,
stylesheet, or link element.

`verified` is derived, never authored:

1. `receipt.proofHash` equals the SHA-256 of the receipt without that field;
2. `receipt.verdict` is `proved`;
3. `receipt.transaction.commit` equals `envelope.source.repository.commit`;
4. every receipt before and after hash equals the envelope's base and target for the same path, with no
   extra path on either side.

Changing the envelope, the receipt, or one file hash therefore drops the card to `unverified` instead
of keeping a stale badge.

## Public filtering

A card is a public artifact. The builder copies no evidence reference, check command, raw output,
failure message, task goal, or file path. A snapshot is published as its id and file count; a scope
file list is published as a count. A scope reference that names a machine-local absolute path
(`/Users/…`, `/home/…`, `/private/…`, a drive letter, or a `..` segment) is left out. A receipt link
that is not a public `https` URL or a site-relative path is omitted with `change-proof-card.link`, and
the card carries no path on this machine.

## Diagnostics

Every problem is a JSON Pointer into the input and a stable code:

| Code | Meaning |
| --- | --- |
| `change-proof-card.receipt-hash` | The proof hash does not match the receipt content. |
| `change-proof-card.verdict` | The receipt's verdict is not `proved`. |
| `change-proof-card.commit` | The receipt is bound to another commit. |
| `change-proof-card.snapshot` | The receipt's files are not the envelope's base and target. |
| `change-proof-card.link` | The receipt link is not public and was omitted. |

## Fixtures

`test/fixtures/verified-change/change-proof-card/` holds the representative cases, and `expected.json`
names each case's status and codes:

| Fixture | Expected |
| --- | --- |
| `input.json` | `verified`; `card.canonical.json` and `card.svg` are the exact bytes. The scope names a private page that the card omits. |
| `private-link.json` | Still `verified`, but the local receipt path is omitted with `change-proof-card.link`. |
| `tampered-envelope.json` | The target hash changed after the receipt: `unverified`, `change-proof-card.snapshot`. |
| `tampered-receipt.json` | The proof hash changed: `unverified`, `change-proof-card.receipt-hash`. |
| `incomplete-receipt.json` | A self-consistent receipt with verdict `incomplete`: `unverified`, `change-proof-card.verdict`. |

`test/change-proof-card-spec.test.ts` checks the fixtures against the envelope and proof contracts.
`test/change-proof-card.test.ts` covers the builder, deterministic ordering, and public filtering.
`test/verified-change/change-proof-card.test.ts` (`acc-030-change-proof-card`) compiles the package and
runs the same cases from the installed artifact, so an absent or unexecuted case fails the release gate.

## Conformance

A producer conforms when the card it builds from the fixture's envelope and receipt is byte-identical to
the checked-in JSON and SVG, and when a changed target hash or receipt hash gives `unverified` with the
same code. A consumer conforms when it reads the JSON, follows the receipt link, and agrees on the
status without importing the engine. Conformance is claimed only for the fields the fixtures exercise.
Registering this scenario in the release ledger happens with the release epic, which owns
`release/scope.json`; this note and the acceptance test are the ledger evidence until then.
