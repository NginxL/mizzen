/**
 * #1772: the execution profile is versioned, and an invalid or incomplete profile fails before execution starts.
 *
 * The tests read the public contract: `parseSandboxProfile` names every problem with a stable `sandbox.*` code, and
 * `runSandbox` returns a denial without spawning the command. The digest covers the semantic profile, so list order
 * never changes identity while a real change always does.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SandboxProfile } from "../../src/contracts/permissions.ts";
import { runSandbox } from "../../src/runtime/sandbox.ts";
import { parseSandboxProfile, sandboxProfileDigest } from "../../src/runtime/sandbox-profile.ts";

const valid = {
  version: 1,
  filesystem: { read: ["**"], write: ["notes/**"] },
  network: { allow: [] },
  env: ["MODE"],
  limits: { cpuMs: 5_000, memoryMb: 256, diskMb: 16, processes: 16, deadlineMs: 5_000, outputBytes: 8_192 },
} as const;

function profileOf(value: unknown): SandboxProfile {
  const parsed = parseSandboxProfile(value);
  assert.deepEqual(parsed.problems, [], JSON.stringify(parsed.problems));
  assert.ok(parsed.profile !== undefined);
  return parsed.profile;
}

test("#1772 a complete profile parses with every default-free field preserved", () => {
  const profile = profileOf(valid);
  assert.equal(profile.version, 1);
  assert.deepEqual(profile.filesystem.read, ["**"]);
  assert.deepEqual(profile.network.allow, []);
  assert.deepEqual(profile.env, ["MODE"]);
  assert.equal(profile.limits.outputBytes, 8_192);
});

test("#1772 an invalid or incomplete profile is refused before the command runs", async () => {
  const broken = [
    { ...valid, version: 2 },
    { ...valid, limits: undefined },
    { ...valid, limits: { ...valid.limits, deadlineMs: 0 } },
    { ...valid, filesystem: { read: ["../etc/passwd"], write: [] } },
    { ...valid, filesystem: { read: [], write: ["/tmp/out"] } },
    { ...valid, filesystem: { read: [], write: ["notes\\out"] } },
    { ...valid, env: ["LD_PRELOAD"] },
    { ...valid, env: ["not a name"] },
    { ...valid, network: { allow: [{ host: "https://example.test", port: 443 }] } },
    { ...valid, network: { allow: [{ host: "example.test", port: 0 }] } },
    { ...valid, surprise: true },
  ];
  for (const value of broken) {
    const parsed = parseSandboxProfile(value);
    assert.ok(parsed.profile === undefined, `refused: ${JSON.stringify(value)}`);
    assert.ok(parsed.problems.length > 0);
    assert.ok(parsed.problems.every((entry) => entry.code.startsWith("sandbox.")), parsed.problems.map((entry) => entry.code).join(","));

    const result = await runSandbox({ profile: value, command: "mizzen-command-that-cannot-exist" });
    assert.equal(result.status, "denied", JSON.stringify(value));
    assert.equal(result.exitCode, null);
    assert.equal(result.stdout, "");
    assert.ok(result.problems.length > 0);
  }
});

test("#1772 every malformed field is named with a stable sandbox code", () => {
  const invalid = [
    null,
    [],
    { ...valid, version: undefined },
    { ...valid, version: 0 },
    { ...valid, filesystem: "**" },
    { ...valid, filesystem: { read: "**", write: [] } },
    { ...valid, filesystem: { read: [""], write: [] } },
    { ...valid, filesystem: { read: ["docs/**", "docs/**"], write: [] } },
    { ...valid, filesystem: { read: [], write: [], extra: true } },
    { ...valid, network: undefined },
    { ...valid, network: { allow: "all" } },
    { ...valid, network: { allow: [null] } },
    { ...valid, network: { allow: [{ host: "example.test", port: 443, scheme: "https" }] } },
    { ...valid, network: { allow: [{ host: 443, port: 443 }] } },
    { ...valid, network: { allow: [{ host: "example.test", port: "443" }] } },
    { ...valid, env: undefined },
    { ...valid, env: "MODE" },
    { ...valid, env: ["MODE", "MODE"] },
    { ...valid, limits: "small" },
    { ...valid, limits: { ...valid.limits, extra: 1 } },
  ];
  for (const value of invalid) {
    const parsed = parseSandboxProfile(value);
    assert.ok(parsed.profile === undefined, JSON.stringify(value));
    assert.ok(parsed.problems.length > 0, JSON.stringify(value));
    assert.ok(parsed.problems.every((entry) => entry.code.startsWith("sandbox.")), parsed.problems.map((entry) => entry.code).join(","));
  }
});

test("#1772 a valid profile runs the command and reports success", async () => {
  const result = await runSandbox({ profile: valid, command: "/bin/sh", args: ["-c", "printf ok"], env: { MODE: "test" } });
  assert.equal(result.status, "ok", result.stderr);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "ok");
  assert.deepEqual(result.problems, []);
  assert.ok(result.receipt !== undefined);
});

test("#1772 a valid profile that names a missing command is a failed result, not a throw", async () => {
  const result = await runSandbox({ profile: valid, command: "mizzen-command-that-cannot-exist" });
  assert.equal(result.status, "failed");
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.length > 0);
});

test("#1772 the profile digest ignores list order and changes with a real change", () => {
  const one = profileOf({ ...valid, filesystem: { read: ["docs/**", "**"], write: ["notes/**"] } });
  const two = profileOf({ ...valid, filesystem: { read: ["**", "docs/**"], write: ["notes/**"] } });
  assert.equal(sandboxProfileDigest(one), sandboxProfileDigest(two));

  const changed = profileOf({ ...valid, limits: { ...valid.limits, diskMb: 32 } });
  assert.notEqual(sandboxProfileDigest(one), sandboxProfileDigest(changed));
  assert.match(sandboxProfileDigest(one), /^[0-9a-f]{64}$/);
});
