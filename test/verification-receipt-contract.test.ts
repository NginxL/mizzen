/**
 * The Versioned Verification Receipt contract, checked against the fixtures the implementation and the installed case
 * read. The fixtures must cover the success case, a changed artifact byte, and a receipt whose required check was
 * removed; every problem must point at the value that produced it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  VerificationReceipt,
  VerificationReceiptCheck,
  VerificationReceiptInput,
  VerificationReceiptKind,
  VerificationReceiptProof,
} from "../src/contracts/verification.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/verification-receipt-spec", import.meta.url));
const KINDS: readonly VerificationReceiptKind[] = ["build", "check", "edit", "publish", "test"];

/** Reads one fixture file. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as T;
}

test("the input fixture names a subject, a required check list, and every mapped proof kind", () => {
  const input = fixture<VerificationReceiptInput>("input.json");
  assert.equal(input.subject.snapshot, "snap-2026-05-01");
  assert.ok(input.subject.id.trim() !== "");
  assert.ok(input.proofs.length > 0 && input.checks.length > 0 && input.required.length > 0);

  const kinds = [...new Set(input.proofs.map((proof) => proof.kind))].sort();
  assert.deepEqual(kinds, [...KINDS].sort(), "the fixture maps check, build, edit, test, and publish proofs");

  const checkIds = new Set(input.checks.map((check) => check.id));
  for (const id of input.required) assert.ok(checkIds.has(id), `${id} is recorded`);
  for (const artifact of input.artifacts ?? []) {
    assert.ok(artifact.path !== "" && !artifact.path.startsWith("/") && !artifact.path.split("/").includes(".."));
    assert.equal(typeof artifact.content, "string");
  }
  for (const proof of input.proofs) {
    assert.ok(proof.ref !== "" && !proof.ref.startsWith("/") && !proof.ref.split("/").includes(".."));
    assert.equal(typeof proof.content, "string");
  }
});

test("the expected result names the id and every failure the release gate must reject", () => {
  const expected = fixture<{
    id: string;
    receipt: string;
    created: { fixture: string };
    missingCheck: { fixture: string; problems: readonly { path: string; code: string }[] };
    modifiedCheck: { fixture: string; problems: readonly { path: string; code: string }[] };
    changedArtifact: { artifact: string; problems: readonly { path: string; code: string }[] };
  }>("expected.json");

  assert.match(expected.id, /^[a-f0-9]{64}$/u);
  assert.equal(expected.created.fixture, "input.json");

  const receipt = fixture<VerificationReceipt>(expected.receipt);
  assert.equal(receipt.version, 1);
  assert.equal(receipt.id, expected.id);
  assert.deepEqual(receipt.required, [...receipt.required].sort());
  assert.deepEqual(receipt.proofs.map((proof) => proof.id), receipt.proofs.map((proof: VerificationReceiptProof) => proof.id).sort());
  assert.deepEqual(receipt.checks.map((check) => check.id), receipt.checks.map((check: VerificationReceiptCheck) => check.id).sort());
  assert.deepEqual(receipt.artifacts.map((artifact) => artifact.path), [...receipt.artifacts.map((artifact) => artifact.path)].sort());

  assert.deepEqual(expected.missingCheck.problems, [{ path: "/required/1", code: "verification-receipt.missing-check" }]);
  assert.deepEqual(expected.modifiedCheck.problems, [{ path: "/id", code: "verification-receipt.digest" }]);
  assert.deepEqual(expected.changedArtifact.problems, [{ path: "/artifacts/0/sha256", code: "verification-receipt.content-mismatch" }]);
  for (const problem of [...expected.missingCheck.problems, ...expected.modifiedCheck.problems, ...expected.changedArtifact.problems]) {
    assert.ok(problem.path === "" || problem.path.startsWith("/"), `${problem.code} is positioned`);
  }
});

test("the missing-check fixture keeps a valid digest so only the missing result is reported", () => {
  const receipt = fixture<VerificationReceipt>("missing-check.json");
  assert.equal(receipt.version, 1);
  assert.match(receipt.id, /^[a-f0-9]{64}$/u);
  const checkIds = new Set(receipt.checks.map((check) => check.id));
  const absent = receipt.required.filter((id) => !checkIds.has(id));
  assert.deepEqual(absent, ["installed-package"]);
  assert.equal(receipt.required.indexOf("installed-package"), 1);
});

test("the modified-check fixture changes only a recorded status", () => {
  const valid = fixture<VerificationReceipt>("valid.receipt.json");
  const modified = fixture<VerificationReceipt>("modified-check.json");
  assert.equal(modified.id, valid.id);
  assert.deepEqual(modified.artifacts, valid.artifacts);
  assert.deepEqual(modified.proofs, valid.proofs);
  const failed = modified.checks.find((check) => check.id === "unit-tests");
  assert.equal(failed?.status, "failed");
  assert.equal(valid.checks.find((check) => check.id === "unit-tests")?.status, "passed");
});
