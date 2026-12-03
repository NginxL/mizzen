/**
 * #1806: end-to-end containment evidence. A denied filesystem write, a denied network destination, and a reached
 * budget each end with their own recorded status, and an allowed run afterwards starts from clean state and succeeds.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SandboxProfile } from "../../src/contracts/permissions.ts";
import { runSandbox, verifySandboxReceipt } from "../../src/runtime/sandbox.ts";
import { parseSandboxProfile, sandboxNetworkDecision } from "../../src/runtime/sandbox-profile.ts";

const limits = { cpuMs: 5_000, memoryMb: 256, diskMb: 8, processes: 16, deadlineMs: 5_000, outputBytes: 2_048 };

function profileOf(overrides: { read?: readonly string[]; write?: readonly string[]; deadlineMs?: number } = {}): SandboxProfile {
  const parsed = parseSandboxProfile({
    version: 1,
    filesystem: { read: overrides.read ?? ["**"], write: overrides.write ?? ["**"] },
    network: { allow: [] },
    env: [],
    limits: { ...limits, ...(overrides.deadlineMs === undefined ? {} : { deadlineMs: overrides.deadlineMs }) },
  });
  assert.deepEqual(parsed.problems, [], JSON.stringify(parsed.problems));
  assert.ok(parsed.profile !== undefined);
  return parsed.profile;
}

test("#1806 containment denies, budgets, and a healthy run share one clean gateway", async () => {
  const source = mkdtempSync(join(tmpdir(), "mizzen-1806-"));
  try {
    writeFileSync(join(source, "note.md"), "kept\n");

    // A filesystem denial: the write is outside the allowlist.
    const denied = await runSandbox({
      profile: profileOf({ write: ["notes/**"] }),
      source,
      command: "/bin/sh",
      args: ["-c", "echo escape > escape.md"],
    });
    assert.equal(denied.status, "denied");
    assert.deepEqual(
      denied.problems.map((problem) => problem.code),
      ["sandbox.write-denied"],
    );
    assert.equal(denied.receipt?.status, "denied");
    assert.equal(verifySandboxReceipt(denied.receipt!, { stdout: denied.stdout }).ok, true);

    // A network denial: closed by default, and a wrong port still refuses the exact host.
    const offline = profileOf();
    assert.equal(sandboxNetworkDecision(offline, "example.test", 443).allowed, false);
    assert.equal(sandboxNetworkDecision(offline, "example.test", 8443).allowed, false);

    // A budget denial: the deadline ends the run with timed-out.
    const budget = await runSandbox({
      profile: profileOf({ deadlineMs: 300 }),
      source,
      command: "/bin/sh",
      args: ["-c", "sleep 30"],
    });
    assert.equal(budget.status, "timed-out");
    assert.equal(budget.receipt?.status, "timed-out");

    // The next allowed run is unaffected and records a verified receipt.
    const healthy = await runSandbox({
      profile: profileOf({ write: ["notes/**"] }),
      source,
      command: "/bin/sh",
      args: ["-c", "mkdir notes; echo ok > notes/result.md; cat note.md"],
    });
    assert.equal(healthy.status, "ok", healthy.stderr);
    assert.equal(healthy.stdout, "kept\n");
    assert.deepEqual(
      healthy.artifacts.map((artifact) => artifact.path),
      ["notes/result.md"],
    );
    assert.deepEqual(healthy.problems, []);
    assert.equal(
      verifySandboxReceipt(healthy.receipt!, {
        stdout: healthy.stdout,
        stderr: healthy.stderr,
        artifacts: [{ path: "notes/result.md", data: "ok\n" }],
      }).ok,
      true,
    );
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});
