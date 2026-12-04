/**
 * The offline change attestation contract, frozen against the fixtures the implementation and the installed case
 * read. The envelope is canonical and byte-identical, every expected case names its files, and the checked-in
 * attestation binds the envelope id, the canonical payload hash, and the target snapshot to one pinned key.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChangeAttestation } from "../src/contracts/attestation.ts";
import type { ChangeEnvelope } from "../src/contracts/edit-transaction.ts";
import { CHANGE_ATTESTATION_VERSION } from "../src/contracts/version.ts";
import { canonicalChangeEnvelope, parseChangeEnvelope } from "../src/verified-change/envelope.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/change-attestation", import.meta.url));

interface Case {
  readonly id: string;
  readonly envelope: string;
  readonly attestation: string | null;
  readonly policy: string;
  readonly state: "trusted" | "untrusted" | "unsigned";
  readonly codes: readonly string[];
}

const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly Case[];
};

/** Reads one fixture. */
function text(name: string): string {
  return readFileSync(join(FIXTURE, name), "utf8");
}

/** Reads one fixture as decoded JSON. */
function fixture(name: string): unknown {
  return JSON.parse(text(name)) as unknown;
}

/** Parses one envelope fixture, requiring it to be valid. */
function envelope(name: string): ChangeEnvelope {
  const parsed = parseChangeEnvelope(fixture(name));
  assert.deepEqual(parsed.problems, []);
  assert.ok(parsed.envelope);
  return parsed.envelope;
}

test("the fixture is versioned and the canonical envelope matches the checked-in bytes", () => {
  assert.equal(EXPECTED.version, CHANGE_ATTESTATION_VERSION);
  assert.equal(CHANGE_ATTESTATION_VERSION, 1);
  assert.equal(canonicalChangeEnvelope(envelope("envelope.json")), text("envelope.canonical.json"));
});

test("every expected case names a checked-in envelope, policy, and state", () => {
  assert.ok(EXPECTED.cases.length >= 6);
  assert.equal(EXPECTED.cases.filter((entry) => entry.state === "trusted").length, 1);
  assert.equal(EXPECTED.cases.filter((entry) => entry.state === "unsigned").length, 1);
  for (const entry of EXPECTED.cases) {
    envelope(entry.envelope);
    assert.deepEqual(Object.keys(fixture(entry.policy) as object).sort(), ["keys", "version"], entry.id);
    assert.ok(entry.codes.length > 0 || entry.state === "trusted", `${entry.id} names its codes`);
    if (entry.attestation !== null) {
      const keys = Object.keys(fixture(entry.attestation) as object);
      for (const key of ["format", "key", "payload", "signature", "version"]) {
        assert.ok(keys.includes(key), `${entry.id} has ${key}`);
      }
    }
  }
});

test("the checked-in attestation binds the envelope id, payload hash, and target snapshot", () => {
  const subject = envelope("envelope.json");
  const attestation = fixture("attestation.json") as ChangeAttestation;
  assert.equal(attestation.version, 1);
  assert.equal(attestation.format, "mizzen-change-attestation");
  assert.equal(attestation.payload.kind, "change-envelope");
  assert.equal(attestation.payload.id, subject.id);
  assert.equal(attestation.payload.snapshot, subject.target.id);
  assert.match(attestation.payload.sha256, /^[0-9a-f]{64}$/u);
  assert.equal(attestation.key.algorithm, "ed25519");
  assert.match(attestation.signature, /^[A-Za-z0-9_-]{86}$/u);

  const policy = fixture("trust-policy.json") as { keys: readonly { id: string; publicKey: string }[] };
  const pinned = policy.keys.find((entry) => entry.id === attestation.key.id);
  assert.ok(pinned, "the signing key is pinned");
  assert.match(pinned.publicKey, /^[A-Za-z0-9_-]+$/u);
});
