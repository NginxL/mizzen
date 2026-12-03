/**
 * #1794: network is closed unless the profile names the exact host and port, and the normal build path stays offline.
 *
 * No destination reaches the network through the sandbox by default. An allowed rule is exact: a different host, port,
 * or scheme never matches. The runner passes no proxy variable, so the offline default is not merely advisory at the
 * policy layer.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SandboxProfile } from "../../src/contracts/permissions.ts";
import { runSandbox } from "../../src/runtime/sandbox.ts";
import { parseSandboxProfile, sandboxNetworkDecision } from "../../src/runtime/sandbox-profile.ts";

const base = {
  version: 1,
  filesystem: { read: [], write: [] },
  network: { allow: [] },
  env: [],
  limits: { cpuMs: 5_000, memoryMb: 256, diskMb: 16, processes: 16, deadlineMs: 5_000, outputBytes: 8_192 },
} as const;

function profileOf(allow: readonly { host: string; port: number }[]): SandboxProfile {
  const parsed = parseSandboxProfile({ ...base, network: { allow } });
  assert.deepEqual(parsed.problems, [], JSON.stringify(parsed.problems));
  assert.ok(parsed.profile !== undefined);
  return parsed.profile;
}

test("#1794 network is denied by default", () => {
  const profile = profileOf([]);
  assert.equal(sandboxNetworkDecision(profile, "example.test", 443).allowed, false);
  assert.equal(sandboxNetworkDecision(profile, "localhost", 80).rule, "network.default-deny");
});

test("#1794 only the exact host and port named by the profile opens", () => {
  const profile = profileOf([{ host: "API.example.test", port: 443 }]);
  assert.equal(sandboxNetworkDecision(profile, "api.example.test", 443).allowed, true);
  assert.equal(sandboxNetworkDecision(profile, "api.example.test", 8443).allowed, false, "the port must match");
  assert.equal(sandboxNetworkDecision(profile, "other.example.test", 443).allowed, false, "the host must match");
});

test("#1794 a rule with a scheme, a missing port, or a duplicate is refused", () => {
  for (const allow of [
    [{ host: "https://example.test", port: 443 }],
    [{ host: "example.test" }],
    [{ host: "example.test", port: 70_000 }],
    [{ host: "example.test", port: 443 }, { host: "EXAMPLE.test", port: 443 }],
  ]) {
    const parsed = parseSandboxProfile({ ...base, network: { allow } });
    assert.ok(parsed.profile === undefined, JSON.stringify(allow));
    assert.ok(parsed.problems.every((problem) => problem.code.startsWith("sandbox.network")));
  }
});

test("#1794 an offline run passes no proxy variable and still works", async () => {
  const result = await runSandbox({
    profile: base,
    command: "/bin/sh",
    args: ["-c", 'printf "%s|%s" "${HTTP_PROXY-unset}" "${HTTPS_PROXY-unset}"'],
  });
  assert.equal(result.status, "ok", result.stderr);
  assert.equal(result.stdout, "unset|unset");
  assert.ok(result.receipt !== undefined);
});
