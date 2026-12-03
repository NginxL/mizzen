/**
 * #1802: streams and artifacts are bounded, unsupported artifact types are not reported, and control or active markup
 * is safe for a report.
 *
 * Text is stored with control sequences removed; HTML is escaped only at the display edge, so a `<script>` is shown and
 * never executed. An artifact over the byte cap is dropped and the run reports `output-limited`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SandboxProfile } from "../../src/contracts/permissions.ts";
import { cleanSandboxOutput, escapeSandboxHtml, isSandboxArtifactType, runSandbox } from "../../src/runtime/sandbox.ts";
import { parseSandboxProfile } from "../../src/runtime/sandbox-profile.ts";

const limits = { cpuMs: 5_000, memoryMb: 256, diskMb: 16, processes: 16, deadlineMs: 5_000, outputBytes: 1_024 };

function profileOf(): SandboxProfile {
  const parsed = parseSandboxProfile({
    version: 1,
    filesystem: { read: ["**"], write: ["**"] },
    network: { allow: [] },
    env: [],
    limits,
  });
  assert.deepEqual(parsed.problems, [], JSON.stringify(parsed.problems));
  assert.ok(parsed.profile !== undefined);
  return parsed.profile;
}

test("#1802 control sequences are removed and active markup is escaped at display time", () => {
  assert.equal(cleanSandboxOutput("\u001b[31mred\u001b[0m"), "red");
  assert.equal(cleanSandboxOutput("a\u0000b\u0007c"), "abc");
  assert.equal(escapeSandboxHtml('<script>alert("x")</script>'), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
});

test("#1802 a run's streams carry no control sequence and keep their text", async () => {
  const result = await runSandbox({
    profile: profileOf(),
    command: "/bin/sh",
    args: ["-c", 'printf "\\033[31mred\\033[0m <script>x</script>"'],
  });
  assert.equal(result.status, "ok");
  assert.equal(result.stdout, "red <script>x</script>");
  assert.equal(result.stdout.includes("\u001b"), false);
});

test("#1802 unsupported artifact types are excluded and reported", async () => {  const result = await runSandbox({
    profile: profileOf(),
    command: "/bin/sh",
    args: ["-c", "echo ok > result.md; echo payload > payload.exe"],
  });
  assert.equal(result.status, "ok");
  assert.deepEqual(
    result.artifacts.map((artifact) => artifact.path),
    ["result.md"],
  );
  assert.deepEqual(
    result.problems.map((problem) => problem.code),
    ["sandbox.artifact-type"],
  );
  assert.equal(isSandboxArtifactType("result.md"), true);
  assert.equal(isSandboxArtifactType("payload.exe"), false);
  assert.equal(isSandboxArtifactType("Makefile"), false);
  assert.equal(isSandboxArtifactType(".env"), false, "a dot file is not an artifact");
});

test("#1802 an oversized artifact is bounded and the run reports output-limited", async () => {
  const result = await runSandbox({
    profile: profileOf(),
    command: "/bin/sh",
    args: ["-c", "head -c 4096 /dev/zero | tr '\\0' 'a' > big.md; echo ok > small.md"],
  });
  assert.equal(result.status, "output-limited");
  assert.deepEqual(
    result.artifacts.map((artifact) => artifact.path),
    ["small.md"],
  );
  assert.deepEqual(
    result.problems.map((problem) => problem.code),
    ["sandbox.artifact-too-large"],
  );
  assert.equal(result.receipt?.resources.diskBytes, 4_099);
});
