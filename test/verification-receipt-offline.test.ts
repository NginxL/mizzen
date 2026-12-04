/**
 * The Versioned Verification Receipt writer and offline verifier (#1602): creation derives every digest and sorts
 * every list, reading refuses a changed body, and verification refuses a changed artifact byte, a missing artifact,
 * and a required check that did not pass.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  canonicalVerificationReceipt,
  createVerificationReceipt,
  readVerificationReceipt,
  verifyVerificationReceipt,
  VERIFICATION_RECEIPT_VERSION,
} from "../src/verification/receipt.ts";
import type {
  VerificationReceipt,
  VerificationReceiptInput,
} from "../src/contracts/verification.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/verification-receipt-spec", import.meta.url));

/** Reads one fixture file. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as T;
}

/** The artifact bytes a producer hands to the verifier. */
function artifactsOf(input: VerificationReceiptInput): Map<string, string> {
  return new Map((input.artifacts ?? []).map((artifact) => [artifact.path, artifact.content as string]));
}

/** A minimal valid input, fresh each time. */
function input(): VerificationReceiptInput {
  return {
    subject: { kind: "test", id: "task-1", snapshot: "snap-1" },
    proofs: [
      { id: "test-report", kind: "test", ref: "proofs/test.json", content: "passed\n" },
    ],
    checks: [
      { id: "unit-tests", status: "passed", output: "4280 passed\n" },
      { id: "lint", status: "passed", output: "clean\n" },
    ],
    artifacts: [{ path: "dist/index.js", content: "export const value = 1;\n" }],
    required: ["unit-tests"],
  };
}

/** Creates a valid receipt from the current input. */
function receiptOf(value: VerificationReceiptInput): VerificationReceipt {
  const result = createVerificationReceipt(value);
  assert.deepEqual(result.problems, []);
  assert.ok(result.receipt !== undefined);
  return result.receipt;
}

test("the fixture builds the checked-in canonical receipt and id", () => {
  const expected = fixture<{ id: string; receipt: string }>("expected.json");
  const inputValue = fixture<VerificationReceiptInput>("input.json");
  const created = createVerificationReceipt(inputValue);
  assert.deepEqual(created.problems, []);
  assert.ok(created.receipt !== undefined);
  assert.equal(created.receipt.id, expected.id);
  assert.equal(canonicalVerificationReceipt(created.receipt), readFileSync(join(FIXTURE, expected.receipt), "utf8"));
  assert.equal(VERIFICATION_RECEIPT_VERSION, 1);
});

test("the same input in any array order gives byte-identical canonical bytes", () => {
  const inputValue = fixture<VerificationReceiptInput>("input.json");
  const reversed: VerificationReceiptInput = {
    subject: inputValue.subject,
    proofs: [...inputValue.proofs].reverse(),
    checks: [...inputValue.checks].reverse(),
    artifacts: [...(inputValue.artifacts ?? [])].reverse(),
    required: [...inputValue.required].reverse(),
  };
  const first = receiptOf(inputValue);
  const second = receiptOf(reversed);
  assert.equal(second.id, first.id);
  assert.equal(canonicalVerificationReceipt(second), canonicalVerificationReceipt(first));
  assert.deepEqual(second.proofs.map((proof) => proof.id), ["build-report", "check-report", "edit-audit", "publish-proposal", "test-report"]);
  assert.deepEqual(second.checks.map((check) => check.id), ["artifact-digest", "installed-package", "unit-tests"]);
  assert.deepEqual(second.artifacts.map((artifact) => artifact.path), ["pages/index.html", "receipt.json"]);
});

test("creation derives proof, check-output, and artifact digests", () => {
  const receipt = receiptOf(input());
  assert.match(receipt.proofs[0]!.sha256, /^[a-f0-9]{64}$/u);
  assert.match(receipt.checks[0]!.output, /^[a-f0-9]{64}$/u);
  assert.equal(receipt.artifacts[0]!.bytes, "export const value = 1;\n".length);
  assert.match(receipt.artifacts[0]!.sha256, /^[a-f0-9]{64}$/u);
});

test("creation reports a duplicate, a bad kind, a bad path, and an uncovered required check", () => {
  const base = input();
  const value: VerificationReceiptInput = {
    ...base,
    proofs: [
      base.proofs[0]!,
      { ...base.proofs[0]!, ref: "../escape.json" },
      { id: "other", kind: "deploy" as never, ref: "proofs/other.json", content: "" },
    ],
    checks: [...base.checks, base.checks[0]!],
    required: ["missing-check"],
  };
  const result = createVerificationReceipt(value);
  assert.equal(result.receipt, undefined);
  const codes = result.problems.map((problem) => problem.code);
  for (const code of ["verification-receipt.duplicate-id", "verification-receipt.invalid-kind", "verification-receipt.invalid-path", "verification-receipt.missing-check"]) {
    assert.ok(codes.includes(code), `${code} is reported`);
  }
  assert.ok(result.problems.every((problem) => problem.message !== ""));
});

test("reading refuses an unknown field, a wrong version, an unsorted list, and a changed body", () => {
  const valid = JSON.parse(readFileSync(join(FIXTURE, "valid.receipt.json"), "utf8"));

  const unknown = { ...valid, extra: true };
  assert.deepEqual(readVerificationReceipt(unknown).problems.map((problem) => ({ path: problem.path, code: problem.code })), [
    { path: "/extra", code: "verification-receipt.unknown-key" },
  ]);

  assert.deepEqual(readVerificationReceipt({ ...valid, version: 2 }).problems.map((problem) => ({ path: problem.path, code: problem.code })), [
    { path: "/version", code: "verification-receipt.version" },
  ]);

  const reversed = { ...valid, checks: [...valid.checks].reverse() };
  assert.ok(readVerificationReceipt(reversed).problems.some((problem) => problem.code === "verification-receipt.unsorted"));

  const changed = { ...valid, subject: { ...valid.subject, id: "build-2026-05-02" } };
  assert.deepEqual(readVerificationReceipt(changed).problems.map((problem) => ({ path: problem.path, code: problem.code })), [
    { path: "/id", code: "verification-receipt.digest" },
  ]);
});

test("a valid receipt verifies only with the exact artifact bytes", () => {
  const inputValue = fixture<VerificationReceiptInput>("input.json");
  const expected = fixture<{ changedArtifact: { artifact: string; problems: readonly { path: string; code: string }[] } }>("expected.json");
  const receipt = receiptOf(inputValue);
  const artifacts = artifactsOf(inputValue);

  const verified = verifyVerificationReceipt(receipt, artifacts);
  assert.equal(verified.ok, true);
  assert.deepEqual(verified.problems, []);
  assert.equal(verified.receipt?.id, receipt.id);

  const changed = new Map(artifacts);
  const page = changed.get(expected.changedArtifact.artifact)!;
  changed.set(expected.changedArtifact.artifact, "!" + page.slice(1));
  assert.deepEqual(
    verifyVerificationReceipt(receipt, changed).problems.map((problem) => ({ path: problem.path, code: problem.code })),
    expected.changedArtifact.problems,
    "one changed byte invalidates the receipt",
  );

  const missing = new Map(artifacts);
  missing.delete(expected.changedArtifact.artifact);
  assert.deepEqual(
    verifyVerificationReceipt(receipt, missing).problems.map((problem) => ({ path: problem.path, code: problem.code })),
    [{ path: "/artifacts/0", code: "verification-receipt.missing-content" }],
  );

  const shortened = new Map(artifacts);
  shortened.set(expected.changedArtifact.artifact, "");
  assert.deepEqual(
    verifyVerificationReceipt(receipt, shortened).problems.map((problem) => ({ path: problem.path, code: problem.code })),
    [{ path: "/artifacts/0/bytes", code: "verification-receipt.content-mismatch" }],
    "a changed byte length is rejected before hashing",
  );
});

test("a required check that failed, was skipped, or never ran fails verification", () => {
  for (const status of ["failed", "skipped", "unrun"] as const) {
    const base = input();
    const value: VerificationReceiptInput = {
      ...base,
      checks: base.checks.map((check) => check.id === "unit-tests" ? { ...check, status } : check),
    };
    const receipt = receiptOf(value);
    const verified = verifyVerificationReceipt(receipt, artifactsOf(value));
    assert.equal(verified.ok, false);
    assert.deepEqual(verified.problems.map((problem) => ({ path: problem.path, code: problem.code })), [
      {
        path: "/checks/1/status",
        code: status === "failed" ? "verification-receipt.check-failed" : "verification-receipt.check-incomplete",
      },
    ]);
  }
});

test("a non-required check may fail without invalidating a receipt whose required checks passed", () => {
  const base = input();
  const value: VerificationReceiptInput = {
    ...base,
    checks: base.checks.map((check) => check.id === "lint" ? { ...check, status: "failed" } : check),
  };
  const verified = verifyVerificationReceipt(receiptOf(value), artifactsOf(value));
  assert.equal(verified.ok, true);
  assert.deepEqual(verified.problems, []);
});

test("the checked-in missing-check and modified-check fixtures give their expected diagnostics", () => {
  const expected = fixture<{
    missingCheck: { fixture: string; problems: readonly { path: string; code: string }[] };
    modifiedCheck: { fixture: string; problems: readonly { path: string; code: string }[] };
  }>("expected.json");
  for (const entry of [expected.missingCheck, expected.modifiedCheck]) {
    const read = readVerificationReceipt(fixture(entry.fixture));
    assert.equal(read.receipt, undefined, `${entry.fixture} is refused`);
    assert.deepEqual(read.problems.map((problem) => ({ path: problem.path, code: problem.code })), entry.problems);
  }
});

test("creation reports every malformed value at its pointer", () => {
  assert.deepEqual(
    createVerificationReceipt("not a receipt").problems.map((problem) => ({ path: problem.path, code: problem.code })),
    [{ path: "", code: "verification-receipt.type" }],
  );

  const base = input();
  const cases: { readonly value: unknown; readonly codes: readonly string[] }[] = [
    { value: { ...base, subject: "x" }, codes: ["verification-receipt.type"] },
    {
      value: { ...base, subject: { kind: "deploy", id: "", snapshot: "" } },
      codes: ["verification-receipt.invalid-kind", "verification-receipt.invalid-subject"],
    },
    {
      value: { ...base, proofs: "x" },
      codes: ["verification-receipt.type"],
    },
    {
      value: { ...base, proofs: [null, { id: "", kind: "deploy", ref: "../x", content: 5 }] },
      codes: ["verification-receipt.type", "verification-receipt.invalid-proof", "verification-receipt.invalid-kind", "verification-receipt.invalid-path"],
    },
    {
      value: { ...base, checks: "x" },
      codes: ["verification-receipt.type"],
    },
    {
      value: { ...base, checks: [null, { id: "", status: "maybe", output: 5 }] },
      codes: ["verification-receipt.type", "verification-receipt.invalid-check"],
    },
    {
      value: { ...base, artifacts: "x" },
      codes: ["verification-receipt.type"],
    },
    {
      value: { ...base, artifacts: [null, { path: "../x", content: 5 }, { path: "same.txt", content: "a" }, { path: "same.txt", content: "b" }] },
      codes: ["verification-receipt.type", "verification-receipt.invalid-path", "verification-receipt.invalid-artifact", "verification-receipt.duplicate-id"],
    },
    {
      value: { ...base, required: "x" },
      codes: ["verification-receipt.type"],
    },
    {
      value: { ...base, required: [5, "unit-tests", "unit-tests"] },
      codes: ["verification-receipt.invalid-check", "verification-receipt.duplicate-id"],
    },
    {
      value: { ...base, proofs: [], checks: [], required: [] },
      codes: ["verification-receipt.empty"],
    },
  ];
  for (const { value, codes } of cases) {
    const result = createVerificationReceipt(value);
    assert.equal(result.receipt, undefined);
    const reported = result.problems.map((problem) => problem.code);
    for (const code of codes) assert.ok(reported.includes(code), `${code} is reported for ${JSON.stringify(value)}`);
  }
});

test("reading reports every malformed value at its pointer", () => {
  const valid = JSON.parse(readFileSync(join(FIXTURE, "valid.receipt.json"), "utf8"));
  const cases: { readonly value: unknown; readonly codes: readonly string[] }[] = [
    { value: "not a receipt", codes: ["verification-receipt.type"] },
    { value: { ...valid, id: 5 }, codes: ["verification-receipt.invalid-digest"] },
    { value: { ...valid, subject: "x" }, codes: ["verification-receipt.type"] },
    {
      value: { ...valid, subject: { kind: "deploy", id: "", snapshot: "" } },
      codes: ["verification-receipt.invalid-kind", "verification-receipt.invalid-subject"],
    },
    {
      value: { ...valid, proofs: [null, { id: "", kind: "deploy", ref: "../x", sha256: "no" }] },
      codes: ["verification-receipt.type", "verification-receipt.invalid-proof", "verification-receipt.invalid-kind", "verification-receipt.invalid-path", "verification-receipt.invalid-digest"],
    },
    {
      value: { ...valid, checks: [null, { id: "", status: "maybe", output: "no" }] },
      codes: ["verification-receipt.type", "verification-receipt.invalid-check", "verification-receipt.invalid-digest"],
    },
    {
      value: { ...valid, artifacts: [null, { path: "../x", sha256: "no", bytes: -1 }] },
      codes: ["verification-receipt.type", "verification-receipt.invalid-path", "verification-receipt.invalid-digest", "verification-receipt.invalid-artifact"],
    },
    {
      value: { ...valid, proofs: "x", checks: "x", artifacts: "x", required: "x" },
      codes: ["verification-receipt.type"],
    },
    {
      value: { ...valid, proofs: [], checks: [], required: [] },
      codes: ["verification-receipt.empty"],
    },
    {
      value: { ...valid, required: ["unit-tests", "artifact-digest"] },
      codes: ["verification-receipt.unsorted"],
    },
    {
      value: { ...valid, required: ["unit-tests", "unit-tests"] },
      codes: ["verification-receipt.duplicate-id"],
    },
    {
      value: { ...valid, required: [5] },
      codes: ["verification-receipt.invalid-check"],
    },
  ];
  for (const { value, codes } of cases) {
    const result = readVerificationReceipt(value);
    assert.equal(result.receipt, undefined);
    const reported = result.problems.map((problem) => problem.code);
    for (const code of codes) assert.ok(reported.includes(code), `${code} is reported for ${JSON.stringify(value)}`);
  }
});
