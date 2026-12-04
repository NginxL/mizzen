/**
 * The versioned offline change attestation (#1604).
 *
 * An attestation is an optional detached Ed25519 signature over one canonical payload: a Verified
 * Change Envelope or a versioned verification receipt. It names the payload kind, id, and SHA-256,
 * the target snapshot the signature binds, and the key id that signed it. A consumer verifies it
 * against a trust policy that pins the public key; the private key never leaves the producer.
 *
 * The statement is canonical JSON without a trailing LF: version, format, payload, key. The
 * signature is the base64url Ed25519 signature over those UTF-8 bytes. Ed25519 is deterministic,
 * so signing the same payload twice gives the same bytes on every platform.
 *
 * `signChangeAttestation` and `verifyChangeAttestation` live in `../verification/attestation.ts`.
 * No engine module becomes public by landing beside them: the contract types are type-only.
 */

/** One attestation format version. Only 1 exists. */
export type ChangeAttestationVersion = 1;

/** The document kinds an attestation may sign. */
export type AttestationPayloadKind = "change-envelope" | "verification-receipt";

/** The only signature algorithm version 1 accepts. */
export type AttestationAlgorithm = "ed25519";

/**
 * How an input stands: `trusted` when every check passed, `untrusted` when an attestation was
 * supplied and failed one, and `unsigned` when none was supplied. `unsigned` is never a pass.
 */
export type AttestationState = "trusted" | "untrusted" | "unsigned";

/** What the signature covers: the payload identity and the snapshot it is bound to. */
export interface AttestationPayload {
  readonly kind: AttestationPayloadKind;
  /** The payload's own id: the envelope id or the receipt's proof hash. */
  readonly id: string;
  /** SHA-256 of the exact payload bytes the signature covers. */
  readonly sha256: string;
  /** The target snapshot id the signature binds. */
  readonly snapshot: string;
}

/** The payload a producer signs, before the id and hashes are derived. */
export interface AttestationSubject {
  readonly kind: AttestationPayloadKind;
  /** The payload's stable id. */
  readonly id: string;
  /** The exact bytes a consumer will read: canonical envelope or formatted receipt text. */
  readonly canonical: string;
  /** The target snapshot id. */
  readonly snapshot: string;
}

/** One pinned public key. A key id is a label the consumer trusts; the key itself is the material. */
export interface AttestationKey {
  /** Stable key id, unique in the trust policy. */
  readonly id: string;
  readonly algorithm: AttestationAlgorithm;
  /** Base64url DER SubjectPublicKeyInfo of the Ed25519 public key. */
  readonly publicKey: string;
}

/** The pinned keys a verifier trusts. There is no implicit key and no key server. */
export interface AttestationTrustPolicy {
  readonly version: ChangeAttestationVersion;
  readonly keys: readonly AttestationKey[];
}

/** The pins a producer signs with. The private key is never written into an attestation. */
export interface AttestationSigningKey {
  /** The key id the trust policy pins. */
  readonly id: string;
  /** A PKCS#8 PEM Ed25519 private key. */
  readonly privateKey: string;
}

/** One detached signature over one payload. */
export interface ChangeAttestation {
  readonly version: ChangeAttestationVersion;
  readonly format: "mizzen-change-attestation";
  readonly payload: AttestationPayload;
  /** The signing key the producer claims; the verifier looks it up in its trust policy. */
  readonly key: {
    readonly id: string;
    readonly algorithm: AttestationAlgorithm;
  };
  /** Base64url Ed25519 signature over the canonical statement bytes. */
  readonly signature: string;
}

/** One reason an attestation could not be read or trusted. */
export interface ChangeAttestationProblem {
  /** JSON Pointer to the offending value, such as `/payload/snapshot`; `""` is the document. */
  readonly path: string;
  /** Stable identifier, such as `attestation.snapshot`. */
  readonly code: string;
  /** What is wrong and what to do instead, in one sentence. */
  readonly message: string;
}

/** The result of reading an untrusted attestation document. */
export interface ChangeAttestationParseResult {
  /** The attestation; present exactly when `problems` is empty. */
  readonly attestation?: ChangeAttestation;
  readonly problems: readonly ChangeAttestationProblem[];
}

/** What one verification decided, with the payload and key it read. */
export interface ChangeAttestationVerification {
  readonly version: ChangeAttestationVersion;
  readonly state: AttestationState;
  /** The payload identity the verifier derived from the supplied bytes. */
  readonly payload: AttestationPayload;
  /** The signing key the attestation named, when it named one. */
  readonly key?: {
    readonly id: string;
    readonly algorithm: AttestationAlgorithm;
  };
  /** Every failure; empty exactly when `state` is `trusted`. */
  readonly problems: readonly ChangeAttestationProblem[];
}
