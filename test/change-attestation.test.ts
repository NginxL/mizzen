/**
 * The offline change attestation contract, checked against the fixtures the implementation and the installed case
 * read. A pinned Ed25519 signature over the canonical envelope verifies; a wrong key, a changed payload, or another
 * snapshot is refused; an absent attestation is reported as `unsigned`, never as valid. Signing the same payload twice
 * gives the same bytes and the receipt shape is bound the same way.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  AttestationTrustPolicy,
  ChangeAttestationProblem,
  ChangeAttestationVerification,
} from "../src/contracts/attestation.ts";
import { CHANGE_ATTESTATION_VERSION } from "../src/contracts/version.ts";
import type { ChangeEnvelope } from "../src/contracts/edit-transaction.ts";
import {
  attestationStatement,
  canonicalChangeAttestation,
  changeEnvelopeSubject,
  parseChangeAttestation,
  signChangeAttestation,
  verificationReceiptSubject,
  verifyChangeAttestation,
} from "../src/verification/attestation.ts";
import { canonicalChangeEnvelope, parseChangeEnvelope } from "../src/verified-change/envelope.ts";
import { provedProof } from "./verification-fixture.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/change-attestation", import.meta.url));

interface Case {
  readonly id: string;
  readonly envelope: string;
  readonly attestation: string | null;
  readonly policy: string;
  readonly state: ChangeAttestationVerification["state"];
  readonly codes: readonly string[];
}

const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly Case[];
};

/** Reads one fixture as decoded JSON. */
function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as unknown;
}

/** Parses one envelope fixture, requiring it to be valid. */
function envelope(name: string): ChangeEnvelope {
  const parsed = parseChangeEnvelope(fixture(name));
  assert.deepEqual(parsed.problems, []);
  assert.ok(parsed.envelope);
  return parsed.envelope;
}

/** The stable codes a result reported. */
function codes(problems: readonly ChangeAttestationProblem[]): readonly string[] {
  return [...new Set(problems.map((entry) => entry.code))].sort();
}

/** A fresh Ed25519 key pair and the policy that pins it. */
function keyPair(): { readonly privateKey: string; readonly policy: AttestationTrustPolicy } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    policy: {
      version: CHANGE_ATTESTATION_VERSION,
      keys: [{ id: "ephemeral-key", algorithm: "ed25519", publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64url") }],
    },
  };
}

test("the fixture is versioned and the canonical envelope matches the fixture bytes", () => {
  assert.equal(EXPECTED.version, CHANGE_ATTESTATION_VERSION);
  assert.equal(CHANGE_ATTESTATION_VERSION, 1);
  assert.ok(EXPECTED.cases.length >= 6);
  assert.equal(EXPECTED.cases.filter((entry) => entry.state === "trusted").length, 1);
  assert.equal(canonicalChangeEnvelope(envelope("envelope.json")), readFileSync(join(FIXTURE, "envelope.canonical.json"), "utf8"));
});

test("every fixture case gives the expected state and diagnostic code", () => {
  for (const entry of EXPECTED.cases) {
    const subject = changeEnvelopeSubject(envelope(entry.envelope));
    const attestation = entry.attestation === null ? null : fixture(entry.attestation);
    const result = verifyChangeAttestation(subject, attestation, fixture(entry.policy));
    assert.equal(result.state, entry.state, entry.id);
    assert.deepEqual(codes(result.problems), [...entry.codes], entry.id);
    assert.equal(result.problems.length === 0, entry.state === "trusted", `${entry.id} is trusted exactly when it has no problems`);
    assert.match(result.payload.sha256, /^[0-9a-f]{64}$/u);
  }
});

test("an absent attestation is unsigned, not trusted", () => {
  const subject = changeEnvelopeSubject(envelope("envelope.json"));
  for (const absent of [undefined, null]) {
    const result = verifyChangeAttestation(subject, absent, fixture("trust-policy.json"));
    assert.equal(result.state, "unsigned");
    assert.equal(result.key, undefined);
    assert.deepEqual(codes(result.problems), ["attestation.unsigned"]);
  }
});

test("the trusted attestation names the key it used and its canonical bytes are stable", () => {
  const subject = changeEnvelopeSubject(envelope("envelope.json"));
  const attestation = parseChangeAttestation(fixture("attestation.json")).attestation;
  assert.ok(attestation);
  const result = verifyChangeAttestation(subject, attestation, fixture("trust-policy.json"));
  assert.equal(result.state, "trusted");
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.key, { id: "attestation-key-1", algorithm: "ed25519" });
  assert.equal(result.payload.kind, "change-envelope");
  assert.equal(result.payload.id, subject.id);
  assert.equal(result.payload.snapshot, subject.snapshot);
  assert.deepEqual(JSON.parse(canonicalChangeAttestation(attestation)), attestation);
  assert.ok(canonicalChangeAttestation(attestation).endsWith("\n"));
  const statement = attestationStatement(attestation);
  assert.ok(statement.startsWith('{"format":"mizzen-change-attestation",'));
  assert.ok(statement.endsWith(',"version":1}'));
  assert.equal(statement.includes('"signature"'), false);
  assert.equal(statement.includes("\n"), false);
});

test("signing the same payload twice gives the same attestation, and the signature verifies", () => {
  const subject = changeEnvelopeSubject(envelope("envelope.json"));
  const { privateKey, policy } = keyPair();
  const first = signChangeAttestation(subject, { id: "ephemeral-key", privateKey });
  const second = signChangeAttestation(subject, { id: "ephemeral-key", privateKey });
  assert.equal(canonicalChangeAttestation(first), canonicalChangeAttestation(second));
  const trusted = verifyChangeAttestation(subject, first, policy);
  assert.equal(trusted.state, "trusted");
  assert.deepEqual(trusted.problems, []);

  const changed = verifyChangeAttestation(
    { ...subject, canonical: `${subject.canonical} ` },
    first,
    policy,
  );
  assert.equal(changed.state, "untrusted");
  assert.ok(codes(changed.problems).includes("attestation.payload"));
});

test("a signature made by another key under a pinned key id is refused", () => {
  const subject = changeEnvelopeSubject(envelope("envelope.json"));
  const pinned = keyPair();
  const other = keyPair();
  const trusted = signChangeAttestation(subject, { id: "ephemeral-key", privateKey: pinned.privateKey });
  const impostor = signChangeAttestation(subject, { id: "ephemeral-key", privateKey: other.privateKey });
  const result = verifyChangeAttestation(subject, { ...trusted, signature: impostor.signature }, pinned.policy);
  assert.equal(result.state, "untrusted");
  assert.ok(codes(result.problems).includes("attestation.signature"));
});

test("a verification receipt is bound to its proof hash and snapshot the same way", () => {
  const proof = provedProof();
  const subject = verificationReceiptSubject(proof);
  assert.equal(subject.kind, "verification-receipt");
  assert.equal(subject.id, proof.proofHash);
  assert.equal(subject.snapshot, proof.snapshot.id);

  const { privateKey, policy } = keyPair();
  const attestation = signChangeAttestation(subject, { id: "ephemeral-key", privateKey });
  const trusted = verifyChangeAttestation(subject, attestation, policy);
  assert.equal(trusted.state, "trusted");
  assert.deepEqual(trusted.problems, []);

  const otherSnapshot = verifyChangeAttestation(
    { ...subject, snapshot: "f".repeat(64) },
    attestation,
    policy,
  );
  assert.equal(otherSnapshot.state, "untrusted");
  assert.ok(codes(otherSnapshot.problems).includes("attestation.snapshot"));
});

test("a malformed policy and a duplicate pinned key are refused before any signature is trusted", () => {
  const subject = changeEnvelopeSubject(envelope("envelope.json"));
  const attestation = fixture("attestation.json");
  for (const policy of [
    { version: 1, keys: [] , extra: true },
    { version: 2, keys: [] },
    { version: 1, keys: [{ id: "attestation-key-1", algorithm: "ed25519", publicKey: "AA" }, { id: "attestation-key-1", algorithm: "ed25519", publicKey: "BB" }] },
  ]) {
    const result = verifyChangeAttestation(subject, attestation, policy);
    assert.equal(result.state, "untrusted");
    assert.ok(codes(result.problems).includes("attestation.policy"));
  }
});

test("a malformed attestation is refused at each field with a positioned code", () => {
  const cases: readonly { readonly value: unknown; readonly path: string; readonly code: string }[] = [
    { value: [], path: "", code: "attestation.invalid" },
    { value: { ...fixture("attestation.json") as object, version: 2 }, path: "/version", code: "attestation.version" },
    { value: { ...fixture("attestation.json") as object, format: "other" }, path: "/format", code: "attestation.format" },
    { value: { ...fixture("attestation.json") as object, payload: null }, path: "/payload", code: "attestation.invalid" },
    { value: { ...fixture("attestation.json") as object, payload: { kind: "change-envelope" } }, path: "/payload/id", code: "attestation.payload" },
    { value: { ...fixture("attestation.json") as object, payload: { kind: "other", id: "x", sha256: "0".repeat(64), snapshot: "y" } }, path: "/payload/kind", code: "attestation.payload" },
    { value: { ...fixture("attestation.json") as object, payload: { kind: "change-envelope", id: "x", sha256: "0".repeat(64), snapshot: "y", extra: 1 } }, path: "/payload/extra", code: "attestation.unknown-key" },
    { value: { ...fixture("attestation.json") as object, key: [] }, path: "/key", code: "attestation.invalid" },
    { value: { ...fixture("attestation.json") as object, key: { id: "k", algorithm: "ed25519", extra: 1 } }, path: "/key/extra", code: "attestation.unknown-key" },
    { value: { ...fixture("attestation.json") as object, key: { id: "", algorithm: "ed25519" } }, path: "/key/id", code: "attestation.key" },
    { value: { ...fixture("attestation.json") as object, key: { id: "k", algorithm: "rsa" } }, path: "/key/algorithm", code: "attestation.key" },
    { value: { ...fixture("attestation.json") as object, signature: "not-a-signature" }, path: "/signature", code: "attestation.signature" },
  ];
  for (const entry of cases) {
    const parsed = parseChangeAttestation(entry.value);
    assert.equal(parsed.attestation, undefined, `${entry.path} refuses the document`);
    assert.ok(parsed.problems.some((problem) => problem.path === entry.path && problem.code === entry.code), `${entry.path} ${entry.code}`);
  }
});

test("a malformed trust policy and an unusable pinned key are refused", () => {
  const subject = changeEnvelopeSubject(envelope("envelope.json"));
  const attestation = fixture("attestation.json");
  for (const policy of [null, "policy", { version: 1, keys: "key" }, { version: 1, keys: [{ id: "attestation-key-1", algorithm: "ed25519" }] }]) {
    const result = verifyChangeAttestation(subject, attestation, policy);
    assert.equal(result.state, "untrusted");
    assert.ok(codes(result.problems).includes("attestation.policy"), JSON.stringify(policy));
  }
  const unusable = { version: 1, keys: [{ id: "attestation-key-1", algorithm: "ed25519", publicKey: "AA" }] };
  const result = verifyChangeAttestation(subject, attestation, unusable);
  assert.equal(result.state, "untrusted");
  assert.ok(codes(result.problems).includes("attestation.signature"));
});

test("an unknown field in an attestation is refused with its positioned diagnostic", () => {
  const parsed = parseChangeAttestation(fixture("attestation-invalid.json"));
  assert.equal(parsed.attestation, undefined);
  assert.deepEqual(parsed.problems.map((entry) => ({ path: entry.path, code: entry.code })), [
    { path: "/extra", code: "attestation.unknown-key" },
  ]);
});
