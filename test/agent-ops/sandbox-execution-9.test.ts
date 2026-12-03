/**
 * #1804: a receipt records what a deterministic run did, and an offline reader can verify it without rerunning.
 *
 * Two runs of the same command over the same source share profile, snapshot, status, and output digests. A changed
 * stream or artifact, a missing one, and an unexpected one are each named with a stable code.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SandboxReceipt } from "../../src/contracts/permissions.ts";
import { runSandbox, verifySandboxReceipt } from "../../src/runtime/sandbox.ts";

const profile = {
  version: 1,
  filesystem: { read: ["**"], write: ["**"] },
  network: { allow: [] },
  env: [],
  limits: { cpuMs: 5_000, memoryMb: 256, diskMb: 16, processes: 16, deadlineMs: 5_000, outputBytes: 8_192 },
} as const;

const command = "/bin/sh";
const args = ["-c", "printf 'result\\n' > report.md; printf 'hello\\n'"];

function sourceFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-1804-"));
  writeFileSync(join(dir, "note.md"), "kept\n");
  return dir;
}

async function runOnce(source: string) {
  return runSandbox({ profile, source, command, args });
}

function receiptOf(result: Awaited<ReturnType<typeof runOnce>>): SandboxReceipt {
  assert.ok(result.receipt !== undefined);
  return result.receipt;
}

test("#1804 two identical runs produce the same deterministic receipt", async () => {
  const source = sourceFolder();
  try {
    const first = receiptOf(await runOnce(source));
    const second = receiptOf(await runOnce(source));
    assert.equal(first.profile, second.profile);
    assert.equal(first.snapshot, second.snapshot);
    assert.equal(first.status, second.status);
    assert.equal(first.exitCode, second.exitCode);
    assert.deepEqual(first.stdout, second.stdout);
    assert.deepEqual(first.stderr, second.stderr);
    assert.deepEqual(first.artifacts, second.artifacts);
    assert.deepEqual(first.command, second.command);
    assert.equal(first.profile.length, 64);
    assert.equal(first.snapshot.length, 64);
    assert.deepEqual(first.artifacts.map((artifact) => artifact.path), ["report.md"]);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});

test("#1804 an offline reader verifies the recorded result", async () => {
  const source = sourceFolder();
  try {
    const result = await runOnce(source);
    const receipt = receiptOf(result);
    const verification = verifySandboxReceipt(receipt, {
      stdout: result.stdout,
      stderr: result.stderr,
      artifacts: result.artifacts.map((artifact) => ({ path: artifact.path, data: "result\n" })),
      profile: receipt.profile,
      snapshot: receipt.snapshot,
    });
    assert.deepEqual(verification.problems, []);
    assert.equal(verification.ok, true);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});

test("#1804 a changed stream, a changed artifact, a missing one, and an extra one are each named", async () => {
  const source = sourceFolder();
  try {
    const result = await runOnce(source);
    const receipt = receiptOf(result);

    const changedStream = verifySandboxReceipt(receipt, { stdout: "different\n" });
    assert.equal(changedStream.ok, false);
    assert.deepEqual(
      changedStream.problems.map((problem) => problem.code),
      ["sandbox.output-mismatch"],
    );

    const changedArtifact = verifySandboxReceipt(receipt, { artifacts: [{ path: "report.md", data: "tampered\n" }] });
    assert.equal(changedArtifact.ok, false);
    assert.deepEqual(
      changedArtifact.problems.map((problem) => problem.code),
      ["sandbox.artifact-mismatch"],
    );

    const missingArtifact = verifySandboxReceipt(receipt, { artifacts: [] });
    assert.deepEqual(
      missingArtifact.problems.map((problem) => problem.code),
      ["sandbox.artifact-missing"],
    );

    const extraArtifact = verifySandboxReceipt(receipt, {
      artifacts: [
        { path: "report.md", data: "result\n" },
        { path: "extra.md", data: "extra\n" },
      ],
    });
    assert.deepEqual(
      extraArtifact.problems.map((problem) => problem.code),
      ["sandbox.artifact-unexpected"],
    );

    const wrongSnapshot = verifySandboxReceipt(receipt, { snapshot: "0".repeat(64) });
    assert.deepEqual(
      wrongSnapshot.problems.map((problem) => problem.code),
      ["sandbox.snapshot-mismatch"],
    );

    const wrongProfile = verifySandboxReceipt(receipt, { profile: "0".repeat(64) });
    assert.deepEqual(
      wrongProfile.problems.map((problem) => problem.code),
      ["sandbox.profile-mismatch"],
    );

    const changedError = verifySandboxReceipt(receipt, { stderr: "different\n" });
    assert.deepEqual(
      changedError.problems.map((problem) => problem.code),
      ["sandbox.output-mismatch"],
    );

    const wrongVersion = verifySandboxReceipt({ ...receipt, version: 2 as 1 });
    assert.deepEqual(
      wrongVersion.problems.map((problem) => problem.code),
      ["sandbox.receipt-version"],
    );
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});
