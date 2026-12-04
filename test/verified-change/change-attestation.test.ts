// acc-030-change-attestation: the compiled package verifies the pinned fixture as trusted, refuses a wrong key, a
// changed payload, and another snapshot with the checked-in codes, reports unsigned input as unsigned, and signs the
// same payload twice to the same bytes. The receipt subject is bound to its proof hash and snapshot. The package is
// compiled into a temporary folder, so this exercises what a consumer installs, not the test sources.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as AttestationModule from "../../src/verification/attestation.ts";
import type * as EnvelopeModule from "../../src/verified-change/envelope.ts";
import type * as Contracts from "../../src/contracts/index.ts";
import type { AttestationTrustPolicy, ChangeAttestationVerification } from "../../src/contracts/attestation.ts";
import type { VerificationProof } from "../../src/contracts/verification.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/change-attestation/", import.meta.url));

interface Case {
  readonly id: string;
  readonly envelope: string;
  readonly attestation: string | null;
  readonly policy: string;
  readonly state: ChangeAttestationVerification["state"];
  readonly codes: readonly string[];
}

let compiled: string;
let module: typeof AttestationModule;
let envelopes: typeof EnvelopeModule;
let contracts: typeof Contracts;

/** Reads one checked-in fixture as decoded JSON. */
function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as unknown;
}

/** Parses one envelope fixture, requiring it to be valid. */
function envelope(name: string): ReturnType<typeof envelopes.parseChangeEnvelope> {
  return envelopes.parseChangeEnvelope(fixture(name));
}

/** The stable codes a result reported. */
function codes(problems: readonly { readonly code: string }[]): readonly string[] {
  return [...new Set(problems.map((entry) => entry.code))].sort();
}

/** A fresh Ed25519 key and the policy that pins it. */
function keyPair(): { readonly privateKey: string; readonly policy: AttestationTrustPolicy } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    policy: {
      version: 1,
      keys: [{ id: "installed-key", algorithm: "ed25519", publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64url") }],
    },
  };
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "change-attestation-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  module = (await import(pathToFileURL(join(compiled, "dist", "verification", "attestation.js")).href)) as typeof AttestationModule;
  envelopes = (await import(pathToFileURL(join(compiled, "dist", "verified-change", "envelope.js")).href)) as typeof EnvelopeModule;
  contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("#1612 the installed package verifies the trusted fixture and reports the signed payload and key", () => {
  assert.equal(contracts.CHANGE_ATTESTATION_VERSION, 1);
  const parsed = envelope("envelope.json");
  assert.deepEqual(parsed.problems, []);
  assert.ok(parsed.envelope);
  const result = module.verifyChangeAttestation(
    module.changeEnvelopeSubject(parsed.envelope),
    fixture("attestation.json"),
    fixture("trust-policy.json"),
  );
  assert.equal(result.state, "trusted");
  assert.deepEqual(result.problems, []);
  assert.equal(module.canonicalChangeAttestation(fixture("attestation.json") as never).endsWith("\n"), true);
  assert.deepEqual(result.key, { id: "attestation-key-1", algorithm: "ed25519" });
  assert.equal(result.payload.id, parsed.envelope.id);
  assert.equal(result.payload.snapshot, parsed.envelope.target.id);
  assert.match(result.payload.sha256, /^[0-9a-f]{64}$/u);
});

test("#1612 the installed package refuses a wrong key, a changed payload, and another snapshot", () => {
  const expected = fixture("expected.json") as { readonly cases: readonly Case[] };
  for (const entry of expected.cases) {
    const parsed = envelope(entry.envelope);
    assert.ok(parsed.envelope, entry.id);
    const attestation = entry.attestation === null ? null : fixture(entry.attestation);
    const result = module.verifyChangeAttestation(
      module.changeEnvelopeSubject(parsed.envelope),
      attestation,
      fixture(entry.policy),
    );
    assert.equal(result.state, entry.state, entry.id);
    assert.deepEqual(codes(result.problems), [...entry.codes], entry.id);
    assert.equal(result.problems.length === 0, entry.state === "trusted", entry.id);
  }
});

test("#1612 the installed package reports unsigned input as unsigned, never trusted", () => {
  const parsed = envelope("envelope.json");
  assert.ok(parsed.envelope);
  const subject = module.changeEnvelopeSubject(parsed.envelope);
  for (const absent of [undefined, null]) {
    const result = module.verifyChangeAttestation(subject, absent, fixture("trust-policy.json"));
    assert.equal(result.state, "unsigned");
    assert.equal(result.key, undefined);
    assert.deepEqual(codes(result.problems), ["attestation.unsigned"]);
  }
  assert.deepEqual(Object.keys(module).sort(), [
    "attestationStatement",
    "canonicalChangeAttestation",
    "changeEnvelopeSubject",
    "parseChangeAttestation",
    "signChangeAttestation",
    "verificationReceiptSubject",
    "verifyChangeAttestation",
  ]);
});

test("#1612 the installed package signs the same payload twice to the same bytes and verifies the result", () => {
  const parsed = envelope("envelope.json");
  assert.ok(parsed.envelope);
  const subject = module.changeEnvelopeSubject(parsed.envelope);
  const { privateKey, policy } = keyPair();
  const first = module.signChangeAttestation(subject, { id: "installed-key", privateKey });
  const second = module.signChangeAttestation(subject, { id: "installed-key", privateKey });
  assert.equal(module.canonicalChangeAttestation(first), module.canonicalChangeAttestation(second));
  const verified = module.verifyChangeAttestation(subject, first, policy);
  assert.equal(verified.state, "trusted");
  assert.deepEqual(verified.problems, []);
  assert.equal(module.attestationStatement(first).includes('"signature"'), false);
});

test("#1612 the installed package signs a verification receipt bound to its proof hash and snapshot", () => {
  const receipt = {
    version: 2,
    snapshot: { content: "a".repeat(64), data: "b".repeat(64), config: "c".repeat(64), tooling: "d".repeat(64), id: "e".repeat(64) },
    proofHash: "f".repeat(64),
    verdict: "proved",
  } as unknown as VerificationProof;
  const subject = module.verificationReceiptSubject(receipt);
  assert.equal(subject.kind, "verification-receipt");
  assert.equal(subject.id, receipt.proofHash);
  assert.equal(subject.snapshot, receipt.snapshot.id);
  const { privateKey, policy } = keyPair();
  const attestation = module.signChangeAttestation(subject, { id: "installed-key", privateKey });
  assert.equal(module.verifyChangeAttestation(subject, attestation, policy).state, "trusted");
  const other = module.verifyChangeAttestation({ ...subject, snapshot: "0".repeat(64) }, attestation, policy);
  assert.equal(other.state, "untrusted");
  assert.ok(codes(other.problems).includes("attestation.snapshot"));
});
