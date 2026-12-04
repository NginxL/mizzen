/**
 * Sign and verify an offline change attestation (#1609).
 *
 * A producer signs one canonical payload—a Verified Change Envelope or a versioned verification
 * receipt—with a pinned Ed25519 key. A consumer verifies the detached signature against its own
 * trust policy, recomputes the payload hash from the bytes it read, and checks the target snapshot
 * the signature binds. A mismatched key, payload, or snapshot is refused instead of trusted, and an
 * input with no attestation is reported as `unsigned`, never as a valid signature.
 *
 * Signing and verification are local and synchronous: no network, no clock, no key server. Ed25519
 * is deterministic, so the same payload and key give the same attestation bytes on every platform.
 */
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import type {
  AttestationKey,
  AttestationPayload,
  AttestationSigningKey,
  AttestationSubject,
  AttestationTrustPolicy,
  ChangeAttestation,
  ChangeAttestationParseResult,
  ChangeAttestationProblem,
  ChangeAttestationVerification,
} from "../contracts/attestation.ts";
import type { ChangeEnvelope } from "../contracts/edit-transaction.ts";
import type { VerificationProof } from "../contracts/verification.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { canonicalChangeEnvelope } from "../verified-change/envelope.ts";
import { formatVerificationProof } from "./proof.ts";

const FORMAT = "mizzen-change-attestation" as const;
const ALGORITHM = "ed25519" as const;
const HASH = /^[0-9a-f]{64}$/u;
const BASE64URL = /^[A-Za-z0-9_-]+$/u;
const VERSION = 1 as const;
const PAYLOAD_KEYS = ["kind", "id", "sha256", "snapshot"] as const;
const ATTESTATION_KEYS = ["format", "key", "payload", "signature", "version"] as const;
const KEY_KEYS = ["algorithm", "id"] as const;

/** The subject of a change envelope: its id, its target snapshot, and its canonical bytes. */
export function changeEnvelopeSubject(envelope: ChangeEnvelope): AttestationSubject {
  return {
    kind: "change-envelope",
    id: envelope.id,
    canonical: canonicalChangeEnvelope(envelope),
    snapshot: envelope.target.id,
  };
}

/** The subject of a versioned verification receipt: its proof hash, input snapshot, and formatted bytes. */
export function verificationReceiptSubject(proof: VerificationProof): AttestationSubject {
  return {
    kind: "verification-receipt",
    id: proof.proofHash,
    canonical: formatVerificationProof(proof),
    snapshot: proof.snapshot.id,
  };
}

/** Reads an untrusted attestation document and checks its shape. The signature is not verified here. */
export function parseChangeAttestation(value: unknown): ChangeAttestationParseResult {
  if (!isRecord(value)) {
    return { problems: [problem("", "attestation.invalid", "An attestation must be a JSON object; write one document with `version`, `format`, `payload`, `key`, and `signature`.")] };
  }
  const problems: ChangeAttestationProblem[] = [];
  for (const key of Object.keys(value).sort(byCode)) {
    if (!(ATTESTATION_KEYS as readonly string[]).includes(key)) {
      problems.push(problem(`/${key}`, "attestation.unknown-key", `Unknown field \`${key}\`; remove it or use a field the attestation contract names.`));
    }
  }
  if (value.version !== VERSION) {
    problems.push(problem("/version", "attestation.version", "Only change-attestation version 1 is supported; set `version` to 1."));
  }
  if (value.format !== FORMAT) {
    problems.push(problem("/format", "attestation.format", `\`format\` must be "${FORMAT}".`));
  }
  const payload = payloadOf(value.payload, problems);
  const key = keyOf(value.key, problems);
  if (typeof value.signature !== "string" || !BASE64URL.test(value.signature) || Buffer.from(value.signature, "base64url").length !== 64) {
    problems.push(problem("/signature", "attestation.signature", "`signature` must be the base64url Ed25519 signature: 64 bytes."));
  }
  if (payload === undefined || key === undefined || problems.length > 0) return { problems };
  return {
    attestation: { version: VERSION, format: FORMAT, payload, key, signature: value.signature as string },
    problems,
  };
}

/** The exact statement bytes a signature covers: canonical JSON without the signature or a trailing LF. */
export function attestationStatement(attestation: ChangeAttestation): string {
  return canonicalJson({ version: attestation.version, format: attestation.format, payload: attestation.payload, key: attestation.key });
}

/** The document a producer writes: canonical JSON and one trailing LF. */
export function canonicalChangeAttestation(attestation: ChangeAttestation): string {
  return `${canonicalJson(attestation)}\n`;
}

/** Signs one payload with one Ed25519 private key. The same inputs give the same attestation. */
export function signChangeAttestation(subject: AttestationSubject, key: AttestationSigningKey): ChangeAttestation {
  const unsigned = {
    version: VERSION,
    format: FORMAT,
    payload: payloadOfSubject(subject),
    key: { id: key.id, algorithm: ALGORITHM },
  };
  const signature = sign(null, Buffer.from(canonicalJson(unsigned), "utf8"), createPrivateKey(key.privateKey)).toString("base64url");
  return { ...unsigned, signature };
}

/**
 * Verifies one attestation against a trust policy and the payload the caller actually read. The
 * payload hash is recomputed, so a changed envelope or receipt cannot match a signature made for
 * another one.
 */
export function verifyChangeAttestation(
  subject: AttestationSubject,
  attestation: unknown,
  policy: unknown,
): ChangeAttestationVerification {
  const expected = payloadOfSubject(subject);
  if (attestation === undefined || attestation === null) {
    return {
      version: VERSION,
      state: "unsigned",
      payload: expected,
      problems: [problem("/attestation", "attestation.unsigned", "No attestation was supplied; an unsigned change is not trusted.")],
    };
  }

  const problems: ChangeAttestationProblem[] = [];
  const keys = trustKeysOf(policy, problems);
  const parsed = parseChangeAttestation(attestation);
  problems.push(...parsed.problems);
  const signed = parsed.attestation;
  if (signed === undefined) {
    return { version: VERSION, state: "untrusted", payload: expected, problems };
  }

  if (signed.payload.kind !== expected.kind || signed.payload.id !== expected.id) {
    problems.push(problem("/payload", "attestation.payload", `The attestation signs ${signed.payload.kind} \`${signed.payload.id}\`, not ${expected.kind} \`${expected.id}\`.`));
  }
  if (signed.payload.sha256 !== expected.sha256) {
    problems.push(problem("/payload/sha256", "attestation.payload", "The signature covers different payload bytes; sign the canonical payload the consumer reads."));
  }
  if (signed.payload.snapshot !== expected.snapshot) {
    problems.push(problem("/payload/snapshot", "attestation.snapshot", `The attestation binds snapshot \`${signed.payload.snapshot}\`, not \`${expected.snapshot}\`.`));
  }

  const pinned = keys?.get(signed.key.id);
  if (pinned === undefined) {
    problems.push(problem("/key/id", "attestation.key", `Key \`${signed.key.id}\` is not pinned in the trust policy; add it only when the producer is trusted.`));
  } else if (pinned.algorithm !== signed.key.algorithm) {
    problems.push(problem("/key/algorithm", "attestation.key", `Key \`${signed.key.id}\` is pinned as ${pinned.algorithm}, not ${signed.key.algorithm}.`));
  } else if (!signatureValid(signed, pinned)) {
    problems.push(problem("/signature", "attestation.signature", "The Ed25519 signature does not match the statement and the pinned key."));
  }

  return {
    version: VERSION,
    state: problems.length === 0 ? "trusted" : "untrusted",
    payload: expected,
    key: signed.key,
    problems,
  };
}

/** The payload identity and hash of one subject. */
function payloadOfSubject(subject: AttestationSubject): AttestationPayload {
  return {
    kind: subject.kind,
    id: subject.id,
    sha256: sha256(subject.canonical),
    snapshot: subject.snapshot,
  };
}

/** Validates the JSON `payload` object. */
function payloadOf(value: unknown, problems: ChangeAttestationProblem[]): AttestationPayload | undefined {
  if (!isRecord(value)) {
    problems.push(problem("/payload", "attestation.invalid", "`payload` must be an object with `kind`, `id`, `sha256`, and `snapshot`."));
    return undefined;
  }
  let valid = true;
  for (const key of Object.keys(value).sort(byCode)) {
    if (!(PAYLOAD_KEYS as readonly string[]).includes(key)) {
      problems.push(problem(`/payload/${key}`, "attestation.unknown-key", `Unknown payload field \`${key}\`.`));
      valid = false;
    }
  }
  const kind = value.kind;
  if (kind !== "change-envelope" && kind !== "verification-receipt") {
    problems.push(problem("/payload/kind", "attestation.payload", "`payload.kind` must be \"change-envelope\" or \"verification-receipt\"."));
    valid = false;
  }
  for (const key of ["id", "snapshot"] as const) {
    if (typeof value[key] !== "string" || (value[key] as string).trim() === "") {
      problems.push(problem(`/payload/${key}`, "attestation.payload", `\`payload.${key}\` must be a non-empty id.`));
      valid = false;
    }
  }
  if (typeof value.sha256 !== "string" || !HASH.test(value.sha256)) {
    problems.push(problem("/payload/sha256", "attestation.payload", "`payload.sha256` must be the lowercase SHA-256 of the signed bytes."));
    valid = false;
  }
  if (!valid) return undefined;
  return { kind: kind as AttestationPayload["kind"], id: value.id as string, sha256: value.sha256 as string, snapshot: value.snapshot as string };
}

/** Validates the JSON `key` object. */
function keyOf(value: unknown, problems: ChangeAttestationProblem[]): ChangeAttestation["key"] | undefined {
  if (!isRecord(value)) {
    problems.push(problem("/key", "attestation.invalid", "`key` must be an object with `id` and `algorithm`."));
    return undefined;
  }
  let valid = true;
  for (const key of Object.keys(value).sort(byCode)) {
    if (!(KEY_KEYS as readonly string[]).includes(key)) {
      problems.push(problem(`/key/${key}`, "attestation.unknown-key", `Unknown key field \`${key}\`.`));
      valid = false;
    }
  }
  if (typeof value.id !== "string" || value.id.trim() === "") {
    problems.push(problem("/key/id", "attestation.key", "`key.id` must be a non-empty key id."));
    valid = false;
  }
  if (value.algorithm !== ALGORITHM) {
    problems.push(problem("/key/algorithm", "attestation.key", `Only the ${ALGORITHM} algorithm is supported; set \`key.algorithm\` to "${ALGORITHM}".`));
    valid = false;
  }
  if (!valid) return undefined;
  return { id: value.id as string, algorithm: ALGORITHM };
}

/** Reads and validates a trust policy, returning its keys by id. */
function trustKeysOf(policy: unknown, problems: ChangeAttestationProblem[]): Map<string, AttestationKey> | undefined {
  if (!isRecord(policy)) {
    problems.push(problem("/policy", "attestation.policy", "The trust policy must be an object with `version` and `keys`."));
    return undefined;
  }
  let valid = true;
  for (const key of Object.keys(policy).sort(byCode)) {
    if (key !== "version" && key !== "keys") {
      problems.push(problem(`/policy/${key}`, "attestation.policy", `Unknown trust policy field \`${key}\`; pin keys under \`keys\`.`));
      valid = false;
    }
  }
  if (policy.version !== VERSION) {
    problems.push(problem("/policy/version", "attestation.policy", "Only trust-policy version 1 is supported; set `version` to 1."));
    valid = false;
  }
  if (!Array.isArray(policy.keys)) {
    problems.push(problem("/policy/keys", "attestation.policy", "`keys` must list the public keys the verifier trusts."));
    return undefined;
  }
  const keys = new Map<string, AttestationKey>();
  (policy.keys as readonly unknown[]).forEach((entry, index) => {
    const path = `/policy/keys/${index}`;
    if (!isRecord(entry) || typeof entry.id !== "string" || entry.id.trim() === "" || entry.algorithm !== ALGORITHM ||
      typeof entry.publicKey !== "string" || !BASE64URL.test(entry.publicKey)) {
      problems.push(problem(path, "attestation.policy", `\`${path}\` must name a non-empty id, the ${ALGORITHM} algorithm, and a base64url public key.`));
      valid = false;
      return;
    }
    if (keys.has(entry.id)) {
      problems.push(problem(`${path}/id`, "attestation.policy", `Key \`${entry.id}\` is pinned twice; keep one entry.`));
      valid = false;
      return;
    }
    keys.set(entry.id, { id: entry.id, algorithm: ALGORITHM, publicKey: entry.publicKey });
  });
  return valid ? keys : undefined;
}

/** True when the signature matches the statement under the pinned key. */
function signatureValid(attestation: ChangeAttestation, key: AttestationKey): boolean {
  try {
    const publicKey = createPublicKey({ key: Buffer.from(key.publicKey, "base64url"), format: "der", type: "spki" });
    return verify(null, Buffer.from(attestationStatement(attestation), "utf8"), publicKey, Buffer.from(attestation.signature, "base64url"));
  } catch {
    return false;
  }
}

/** Builds one problem. */
function problem(path: string, code: string, message: string): ChangeAttestationProblem {
  return { path, code, message };
}

/** True for a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Sorts by code point so every platform reports the same order. */
function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
