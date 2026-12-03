/**
 * #1797: every run obeys its deadline, output, and disk ceilings, and a limit end is its own result.
 *
 * The tests use only limits the host can enforce everywhere: a wall-clock deadline, a byte cap on each stream, and the
 * overlay disk budget (through `ulimit -f` and a post-run check). A healthy run after each limit shows the gateway
 * itself stays usable.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SandboxProfile } from "../../src/contracts/permissions.ts";
import { runSandbox } from "../../src/runtime/sandbox.ts";
import { parseSandboxProfile } from "../../src/runtime/sandbox-profile.ts";

const limits = { cpuMs: 5_000, memoryMb: 256, diskMb: 1, processes: 16, deadlineMs: 5_000, outputBytes: 1_024 };

function profileOf(overrides: Partial<typeof limits> = {}): SandboxProfile {
  const parsed = parseSandboxProfile({
    version: 1,
    filesystem: { read: ["**"], write: ["**"] },
    network: { allow: [] },
    env: [],
    limits: { ...limits, ...overrides },
  });
  assert.deepEqual(parsed.problems, [], JSON.stringify(parsed.problems));
  assert.ok(parsed.profile !== undefined);
  return parsed.profile;
}

test("#1797 the deadline ends a long run with timed-out, and the next run is healthy", async () => {
  const profile = profileOf({ deadlineMs: 300 });
  const limited = await runSandbox({ profile, command: "/bin/sh", args: ["-c", "sleep 30"] });
  assert.equal(limited.status, "timed-out");
  assert.ok(limited.durationMs < 3_000, `the process group was killed (${limited.durationMs}ms)`);
  assert.notEqual(limited.exitCode, 0);

  const healthy = await runSandbox({ profile, command: "/bin/echo", args: ["alive"] });
  assert.equal(healthy.status, "ok");
  assert.equal(healthy.stdout, "alive\n");
});

test("#1797 an output flood is bounded and reported as output-limited", async () => {
  const profile = profileOf();
  const limited = await runSandbox({
    profile,
    command: "/bin/sh",
    args: ["-c", "head -c 100000 /dev/zero | tr '\\0' 'A'"],
  });
  assert.equal(limited.status, "output-limited");
  assert.ok(limited.resources.outputBytes <= limits.outputBytes + 64, `output stays near the cap (${limited.resources.outputBytes})`);
  assert.ok(limited.stdout.length < 2_000, "the returned stream is the bounded one");

  const healthy = await runSandbox({ profile, command: "/bin/echo", args: ["alive"] });
  assert.equal(healthy.status, "ok");
});

test("#1797 the disk budget stops a large write with limit-reached", async () => {
  const profile = profileOf();
  const limited = await runSandbox({
    profile,
    command: "/bin/sh",
    args: ["-c", "head -c 4194304 /dev/zero > big.bin"],
  });
  assert.equal(limited.status, "limit-reached", JSON.stringify(limited.problems));
  assert.ok(limited.resources.diskBytes > limits.diskMb * 1_024 * 1_024, "the overlay reports the budget it exceeded");

  const healthy = await runSandbox({ profile, command: "/bin/echo", args: ["alive"] });
  assert.equal(healthy.status, "ok");
});
