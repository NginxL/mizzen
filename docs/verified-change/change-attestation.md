# Offline Change Attestation

Status: version 1, specified for 0.3.0 (`030-change-attestation`, #1539, #1604, #1609, #1612). This note fixes the
public contract; the signer and verifier compile into the package as `dist/verification/attestation.js`.

An attestation is an optional detached signature over one change payload. It says which payload was signed, by which
pinned key, over exactly which bytes, and against which target snapshot. A consumer verifies it offline with its own
trust policy; an input without one is reported as `unsigned`, never as a valid signature.

There is no key server, no certificate chain, no clock, and no network. Trust is the list of public keys the consumer
chose to pin, and the private key never leaves the producer.

## Terms

- **Payload** is a canonical Verified Change Envelope (`change-envelope`) or a formatted versioned verification proof
  (`verification-receipt`).
- **Subject** is the payload kind, its stable id, its target snapshot id, and the exact bytes a consumer reads.
- **Statement** is the canonical JSON the signature covers: `version`, `format`, `payload`, `key`, without the
  signature and without a trailing LF.
- **Trust policy** pins key ids to Ed25519 public keys. There is no implicit key: an unlisted id is refused.
- **State** is `trusted`, `untrusted`, or `unsigned`.

## Version boundary

`CHANGE_ATTESTATION_VERSION` is `1`, exported from `@velella/mizzen/contracts` and written as `version` on every
attestation and result. Additive fields keep version 1; a change to the statement bytes, the payload kinds, the
signature algorithm, or what a state means bumps it.

The contract types live in `src/contracts/attestation.ts` and are type-only. Signing and verification live in
`src/verification/attestation.ts`, so the package entry stays `version` only and no engine module becomes public by
landing beside it.

Version 1 accepts Ed25519 only. Ed25519 is deterministic: signing the same payload with the same key twice gives the
same bytes on every platform, so two producers can be compared byte for byte.

## Input

```ts
interface AttestationSubject {
  readonly kind: "change-envelope" | "verification-receipt";
  readonly id: string;        // envelope id or receipt proof hash
  readonly canonical: string; // the exact payload bytes
  readonly snapshot: string;  // the target snapshot id
}

interface AttestationSigningKey {
  readonly id: string;        // the key id the trust policy pins
  readonly privateKey: string; // PKCS#8 PEM; never written into an attestation
}

interface AttestationTrustPolicy {
  readonly version: 1;
  readonly keys: readonly {
    readonly id: string;
    readonly algorithm: "ed25519";
    readonly publicKey: string; // base64url DER SubjectPublicKeyInfo
  }[];
}
```

`changeEnvelopeSubject(envelope)` builds the subject from a parsed envelope: its id, `canonicalChangeEnvelope`
bytes, and `target.id`. `verificationReceiptSubject(proof)` builds one from a version-2 proof: `proofHash`,
`formatVerificationProof` bytes, and `snapshot.id`.

## Output

`signChangeAttestation(subject, key)` returns one `ChangeAttestation`:

```ts
interface ChangeAttestation {
  readonly version: 1;
  readonly format: "mizzen-change-attestation";
  readonly payload: {
    readonly kind: "change-envelope" | "verification-receipt";
    readonly id: string;
    readonly sha256: string;   // SHA-256 of the signed bytes
    readonly snapshot: string; // the target snapshot the signature binds
  };
  readonly key: { readonly id: string; readonly algorithm: "ed25519" };
  readonly signature: string;  // base64url Ed25519, 64 bytes
}
```

`canonicalChangeAttestation(attestation)` is the document a producer writes: canonical JSON with one trailing LF.
`attestationStatement(attestation)` is the text a producer signs, so an independent implementation can reproduce it
without the engine: canonical JSON with sorted keys, no insignificant whitespace, no trailing LF.

```text
{"format":"mizzen-change-attestation","key":{"algorithm":"ed25519","id":"attestation-key-1"},"payload":{"id":"…","kind":"change-envelope","sha256":"…","snapshot":"…"},"version":1}
```

`verifyChangeAttestation(subject, attestation, policy)` recomputes the payload hash from the bytes the consumer
actually read and returns:

```ts
interface ChangeAttestationVerification {
  readonly version: 1;
  readonly state: "trusted" | "untrusted" | "unsigned";
  readonly payload: { readonly kind: string; readonly id: string; readonly sha256: string; readonly snapshot: string };
  readonly key?: { readonly id: string; readonly algorithm: "ed25519" };
  readonly problems: readonly { readonly path: string; readonly code: string; readonly message: string }[];
}
```

`trusted` means every check passed and `problems` is empty. `untrusted` means an attestation was supplied and failed
at least one check. `unsigned` means none was supplied and always carries `attestation.unsigned`; it is never a pass.
A payload whose own hash no longer matches is the caller's problem to report too: an attestation proves who signed
those bytes, not that the envelope's or receipt's internal hash is correct.

## Diagnostics

Every refusal is a JSON Pointer and a stable code. Structural problems come first, then payload, snapshot, key, and
signature, so a fixture reports the same order everywhere.

| Code | Reported at | When |
|---|---|---|
| `attestation.invalid` | `""`, `/payload`, `/key` | the document is not an object or a required object is missing |
| `attestation.unknown-key` | the unknown field's pointer | a field the contract does not name |
| `attestation.version` | `/version` | the attestation is not version 1 |
| `attestation.format` | `/format` | the format is not `mizzen-change-attestation` |
| `attestation.payload` | `/payload`, `/payload/sha256`, `/payload/kind` | the signed payload kind, id, or bytes differ from what was read |
| `attestation.snapshot` | `/payload/snapshot` | the attestation binds another target snapshot |
| `attestation.key` | `/key/id`, `/key/algorithm` | the key is not pinned, pinned twice, or uses another algorithm |
| `attestation.signature` | `/signature` | the 64-byte signature is malformed or does not verify |
| `attestation.policy` | `/policy/...` | the trust policy is unreadable, versioned otherwise, or malformed |
| `attestation.unsigned` | `/attestation` | no attestation was supplied |

A verification with problems always has `state: "untrusted"` except the unsigned case, which has `state: "unsigned"`;
an absent or unexecuted check never becomes `trusted`.

## Fixtures

`test/fixtures/verified-change/change-attestation/` holds the representative cases, and `expected.json` names each
case's state and codes:

| Fixture | Expected |
|---|---|
| `envelope.json`, `envelope.canonical.json`, `attestation.json`, `trust-policy.json` | The pinned signature verifies as `trusted` with no problems. |
| no attestation | `unsigned` with `attestation.unsigned`. |
| `attestation-wrong-key.json` | The same key id signed by another private key: `untrusted`, `attestation.signature`. |
| `trust-policy-unknown-key.json` | The signing key id is not pinned: `untrusted`, `attestation.key`. |
| `envelope-mismatched.json` | The payload changed after signing: `untrusted`, `attestation.payload`. |
| `attestation-mismatched-snapshot.json` | The attestation binds another snapshot: `untrusted`, `attestation.snapshot` and `attestation.signature`. |
| `attestation-invalid.json` | An unknown field is refused at its pointer: `untrusted`, `attestation.unknown-key`. |

## Receipts

The versioned verification receipt contract (#1599, #1602) is not merged yet. Version 1 therefore signs the existing
version-2 verification proof (`src/verification/proof.ts`) as the `verification-receipt` payload kind: its proof hash
is the payload id, its formatted bytes are signed, and its snapshot id is bound. When the receipt contract lands it
reuses this statement unchanged; only the helper that builds the subject is added.

## Conformance

A producer conforms when an independent implementation builds the same statement bytes from the same payload and
signs them with a pinned Ed25519 key, giving the same attestation. A consumer conforms when it verifies the fixed
fixture as `trusted`, refuses the wrong key, changed payload, and other snapshot with the codes above, and reports
missing input as `unsigned`. Conformance is claimed only for the fields the fixtures exercise.

## Compiled evidence

`node --test test/verified-change/change-attestation.test.ts` compiles the package with `tsconfig.build.json` into a
temporary folder and imports `verification/attestation.js` from it, as a consumer of the artifact does, then reports:

```text
✔ the installed package verifies the trusted fixture and reports the signed payload and key
✔ the installed package refuses a wrong key, a changed payload, and another snapshot
✔ the installed package reports unsigned input as unsigned, never trusted
✔ the installed package signs the same payload twice to the same bytes and verifies the result
✔ the installed package signs a verification receipt bound to its proof hash and snapshot
```

The installed case id is `acc-030-change-attestation`. An absent or unexecuted case leaves the release scope entry
unproven; this note is the ledger evidence until the case is registered in `release/scope.json` with the release cut.
