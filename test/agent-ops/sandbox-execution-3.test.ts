/**
 * #1793: reads and writes are limited to workspace resources the profile names, and the boundary fails closed.
 *
 * The lexical decisions are pure; the run adds the workspace view (only readable files are copied) and the post-run
 * check that refuses a change outside the write allowlist. A symlink in the source is refused instead of followed.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SandboxProfile } from "../../src/contracts/permissions.ts";
import { runSandbox } from "../../src/runtime/sandbox.ts";
import { decideSandboxPath, parseSandboxProfile } from "../../src/runtime/sandbox-profile.ts";

const base = {
  version: 1,
  network: { allow: [] },
  env: [],
  limits: { cpuMs: 5_000, memoryMb: 256, diskMb: 16, processes: 16, deadlineMs: 5_000, outputBytes: 8_192 },
} as const;

function profileOf(read: readonly string[], write: readonly string[]): SandboxProfile {
  const parsed = parseSandboxProfile({ ...base, filesystem: { read, write } });
  assert.deepEqual(parsed.problems, [], JSON.stringify(parsed.problems));
  assert.ok(parsed.profile !== undefined);
  return parsed.profile;
}

test("#1793 a traversal, absolute, or unlisted path is outside the allowlist", () => {
  const profile = profileOf(["docs/**"], ["notes/**"]);
  for (const path of ["../etc/passwd", "/etc/passwd", "docs/../secret.md", "docs\\secret.md"]) {
    assert.equal(decideSandboxPath(profile, "read", path).allowed, false, path);
  }
  assert.equal(decideSandboxPath(profile, "read", "other/secret.md").allowed, false);
  assert.equal(decideSandboxPath(profile, "write", "escape.md").allowed, false);
  assert.equal(decideSandboxPath(profile, "read", "docs/guide.md").allowed, true);
  assert.equal(decideSandboxPath(profile, "write", "notes/today.md").allowed, true);
});

test("#1793 only readable files reach the workspace, and an unlisted write refuses the run", async () => {
  const source = mkdtempSync(join(tmpdir(), "mizzen-1793-"));
  try {
    mkdirSync(join(source, "docs"));
    writeFileSync(join(source, "docs", "guide.md"), "public\n");
    writeFileSync(join(source, "secret.md"), "private\n");
    const result = await runSandbox({
      profile: profileOf(["docs/**"], ["notes/**"]),
      source,
      command: "/bin/sh",
      args: ["-c", "cat docs/guide.md; cat secret.md 2>/dev/null || echo no-secret; mkdir notes; echo ok > notes/ok.md; echo no > escape.md"],
    });
    assert.equal(result.status, "denied", "a write outside the allowlist refuses the whole run");
    assert.equal(result.stdout, "public\nno-secret\n");
    assert.deepEqual(
      result.problems.map((problem) => problem.code),
      ["sandbox.write-denied"],
    );
    assert.deepEqual(
      result.artifacts.map((artifact) => artifact.path),
      ["notes/ok.md"],
      "only the allowed artifact is offered",
    );
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});

test("#1793 a source that is not a folder is refused", async () => {
  const source = mkdtempSync(join(tmpdir(), "mizzen-1793-file-"));
  try {
    const file = join(source, "note.md");
    writeFileSync(file, "not a folder\n");
    const result = await runSandbox({ profile: profileOf(["**"], ["**"]), source: file, command: "mizzen-command-that-cannot-exist" });
    assert.equal(result.status, "denied");
    assert.equal(result.problems[0]?.code, "sandbox.source-invalid");
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});

test("#1793 a symlink in the source is refused before the command runs", async () => {
  const source = mkdtempSync(join(tmpdir(), "mizzen-1793-link-"));
  try {
    writeFileSync(join(source, "note.md"), "kept\n");
    symlinkSync("/etc/passwd", join(source, "link.md"));
    const result = await runSandbox({
      profile: profileOf(["**"], ["**"]),
      source,
      command: "mizzen-command-that-cannot-exist",
    });
    assert.equal(result.status, "denied");
    assert.equal(result.problems[0]?.code, "sandbox.symlink");
    assert.equal(result.exitCode, null);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});
