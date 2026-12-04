# Versioned Verification Receipt

Status: version 1, specified for 0.3.0 (`030-verification-receipt-spec`, #1537, #1599, #1602, #1607). This note
fixes the public contract; the writer and offline verifier compile into the package as
`dist/verification/receipt.js`.

A receipt is the one document a consumer reads to know that a check, build, edit, test, or publish proposal was
verified, against which proofs and artifact bytes, and by which required checks. It does not replace the existing
proofs; it maps them into one portable record, so a reader does not need the engine pipeline, a network, a clock, or
hidden producer state.

## Version boundary

- `version` is `1`, the only version this release writes and reads. Any other value is refused with
  `verification-receipt.version`.
- Version 1 owns the field names below. An unknown field is refused with `verification-receipt.unknown-key` instead of
  being guessed or ignored.
- `id` is derived, never authored. A supplied id that differs from the derived one is refused with
  `verification-receipt.digest`.
- Additive fields keep version 1. A change to what a field means, to a digest rule, or to the required-check rule
  bumps the version.

## Mapping existing proofs

The receipt maps the proof shapes the engine already writes; it does not define a second copy of them. Each proof
entry keeps its kind, a relative reference, and the SHA-256 of the proof document's exact bytes.

| Receipt kind | Existing proof it maps |
| --- | --- |
| `check` | A check report or `VerificationCheck` result, including its output hash. |
| `build` | Build outputs and their hashes, such as the Portable Knowledge Bundle manifest and entries. |
| `edit` | An edit transaction, edit audit record, or the version 1 edit proof. |
| `test` | A `VerificationProof` version 2 test result, JUnit report, or the plan's check results. |
| `publish` | A publish proposal, authoring-studio proposal, change-set proposal, or release package binding. |

`subject.kind` says what the receipt itself attests; the proofs may cover more than one kind when a proposal carries
several existing proofs.

## Input shape

`createVerificationReceipt(value)` accepts:

| Field | Required | Meaning |
| --- | --- | --- |
| `subject.kind` | yes | `check`, `build`, `edit`, `test`, or `publish`. |
| `subject.id` | yes | The stable id of the proposal. |
| `subject.snapshot` | yes | The source snapshot the receipt was produced from. |
| `proofs` | yes | `[{ id, kind, ref, content }]`; each `content` is a string or byte array and is hashed as UTF-8 when it is a string. |
| `checks` | yes | `[{ id, status, output }]`; `status` is `passed`, `failed`, `skipped`, or `unrun`, and `output` is hashed the same way. |
| `artifacts` | no | `[{ path, content }]`; each artifact is recorded with its byte length and SHA-256. |
| `required` | yes | The check ids a verifier must find passed. |

A `ref` and an artifact `path` are relative, use forward slashes, and have no `..` segment. Proof and check ids are
unique, artifact paths are unique, and every required id must name a recorded check. A receipt needs at least one
proof, one check, and one required check; a receipt that records nothing proves nothing.

## Output shape

The writer returns exactly one of:

- a `VerificationReceipt` with every digest derived and every list sorted;
- a list of `{ path, code, message }` problems, and no receipt.

The receipt carries `version`, `id`, `subject`, `proofs`, `checks`, `artifacts`, and `required`. `proofs` and `checks`
are sorted by id, `artifacts` by path, and `required` by check id.

`id` is the SHA-256 of the canonical receipt without `id`. The same input therefore gives the same id, whatever order
its arrays arrived in.

## Canonical representation

`canonicalVerificationReceipt(receipt)` is the text a producer writes and a consumer hashes:

- object keys sorted by code point at every level;
- no insignificant whitespace, no trailing spaces, exactly one trailing LF;
- no timestamps, host names, or paths outside the receipt.

## Verification

`readVerificationReceipt(value)` checks the version, every key, every shape, duplicate ids, sorting, required-check
coverage, and the receipt's own digest. It reads no artifact content.

`verifyVerificationReceipt(receipt, artifacts)` runs that check and then:

- requires every named artifact to be supplied by path;
- requires its byte length and SHA-256 to match the recorded values;
- requires every check named in `required` to have status `passed`.

Content is hashed as bytes and is never parsed, imported, or executed. A receipt that fails any check is refused
whole and no receipt is returned, so a consumer never uses a partial result. A non-required check may record a
failure without invalidating a receipt whose required checks passed.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, and one sentence that says what to write instead.
The pointer is the position a reader can act on, such as `/required/1` or `/artifacts/0/sha256`.

| Code | When |
| --- | --- |
| `verification-receipt.type` | A required value has the wrong JSON type. |
| `verification-receipt.version` | `version` is not 1. |
| `verification-receipt.unknown-key` | The document carries a field version 1 does not name. |
| `verification-receipt.invalid-kind` | A subject or proof kind is not one of the five proposal kinds. |
| `verification-receipt.invalid-subject` | A subject id or snapshot is empty. |
| `verification-receipt.invalid-proof` | A proof id or content is empty or malformed. |
| `verification-receipt.invalid-check` | A check id, status, output, or required id is malformed. |
| `verification-receipt.invalid-artifact` | An artifact path, digest, or byte length is malformed. |
| `verification-receipt.invalid-path` | A proof ref or artifact path is absolute, uses backslashes, or escapes with `..`. |
| `verification-receipt.invalid-digest` | A digest is not a lowercase SHA-256. |
| `verification-receipt.duplicate-id` | A proof id, check id, required id, or artifact path is listed twice. |
| `verification-receipt.unsorted` | A list is not sorted by its stable key, so there would be two byte forms. |
| `verification-receipt.empty` | `proofs`, `checks`, or `required` is empty. |
| `verification-receipt.missing-check` | `required` names a check the receipt does not record. |
| `verification-receipt.digest` | `id` differs from the SHA-256 of the receipt body. |
| `verification-receipt.check-failed` | A required check recorded `failed`. |
| `verification-receipt.check-incomplete` | A required check recorded `skipped` or `unrun`. |
| `verification-receipt.missing-content` | The receipt names an artifact the verifier did not receive. |
| `verification-receipt.content-mismatch` | An artifact's byte length or SHA-256 differs from the receipt. |

The reader reports every problem it finds before deciding; shape problems stop the digest check, because a digest over
a malformed body proves nothing.

## Fixtures

`test/fixtures/verified-change/verification-receipt-spec/` holds the representative cases:

| Fixture | Expected |
| --- | --- |
| `input.json` | Builds to `valid.receipt.json` with the id in `expected.json`; maps one proof of every kind. |
| `valid.receipt.json` | The canonical bytes and the id a consumer hashes. |
| `missing-check.json` | A valid digest whose required `installed-package` check is absent; refused at `/required/1` with `verification-receipt.missing-check`. |
| `modified-check.json` | A recorded check changed without rebuilding the id; refused at `/id` with `verification-receipt.digest`. |
| `expected.json` | The id, canonical file, and the observed diagnostics for each failure case, including one changed artifact byte. |

`test/verification-receipt-contract.test.ts` checks the fixtures against the contract. `test/verification-receipt-offline.test.ts`
covers creation, ordering, reading, and verification. `test/verified-change/verification-receipt-spec.test.ts`
(`acc-030-verification-receipt-spec`) compiles the package and runs the same create and offline verify from the
installed artifact.

## Conformance

A producer conforms when an independent implementation assembles the same receipt and the canonical bytes match. A
consumer conforms when it verifies the receipt and every artifact hash offline with no engine import, refuses a
changed byte, a changed body, and a missing or unexecuted required check, and never executes receipt content.
Conformance is claimed only for the fields the fixtures exercise.
