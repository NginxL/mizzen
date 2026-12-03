/**
 * #1801: a run removes its own processes and temporary files on success, deadline, and cancellation, and never touches
 * caller-owned files. A later run starts from a clean workspace instead of the previous overlay.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runSandbox } from "../../src/runtime/sandbox.ts";

const limits = { cpuMs: 5_000, memoryMb: 256, diskMb: 16, processes: 16, deadlineMs: 5_000, outputBytes: 8_192 };
const profile = {
  version: 1,
  filesystem: { read: ["**"], write: ["**"] },
  network: { allow: [] },
  env: [],
  limits,
} as const;

/** Points the runner's temporary root at a folder this test owns and can inspect. */
function withTempRoot(): { root: string; restore: () => void } {
  const previous = process.env.TMPDIR;
  const root = mkdtempSync(join(tmpdir(), "mizzen-1801-root-"));
  process.env.TMPDIR = root;
  return {
    root,
    restore: () => {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("#1801 a successful run removes its workspace", async () => {
  const temp = withTempRoot();
  try {
    const result = await runSandbox({ profile, command: "/bin/echo", args: ["done"] });
    assert.equal(result.status, "ok");
    assert.deepEqual(readdirSync(temp.root), [], "nothing the run created remains");
  } finally {
    temp.restore();
  }
});

test("#1801 a timed-out run removes its workspace", async () => {
  const temp = withTempRoot();
  try {
    const result = await runSandbox({ profile: { ...profile, limits: { ...limits, deadlineMs: 200 } }, command: "/bin/sh", args: ["-c", "sleep 30"] });
    assert.equal(result.status, "timed-out");
    assert.deepEqual(readdirSync(temp.root), []);
  } finally {
    temp.restore();
  }
});

test("#1801 a cancelled run removes its workspace", async () => {
  const temp = withTempRoot();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 100);
    try {
      const result = await runSandbox({ profile, command: "/bin/sh", args: ["-c", "sleep 30"], signal: controller.signal });
      assert.equal(result.status, "cancelled");
    } finally {
      clearTimeout(timer);
    }
    assert.deepEqual(readdirSync(temp.root), []);
  } finally {
    temp.restore();
  }
});

test("#1801 a signal that is already aborted never lets the run start", async () => {
  const temp = withTempRoot();
  try {
    const result = await runSandbox({
      profile,
      command: "/bin/sh",
      args: ["-c", "sleep 30"],
      signal: AbortSignal.abort(),
    });
    assert.equal(result.status, "cancelled");
    assert.deepEqual(readdirSync(temp.root), []);
  } finally {
    temp.restore();
  }
});

test("#1801 caller-owned files survive and a later run starts clean", async () => {
  const source = mkdtempSync(join(tmpdir(), "mizzen-1801-source-"));
  const temp = withTempRoot();
  try {
    writeFileSync(join(source, "note.md"), "kept\n");
    const first = await runSandbox({ profile, source, command: "/bin/sh", args: ["-c", "echo leak > left.txt; echo changed > note.md"] });
    assert.equal(first.status, "ok");
    assert.equal(readFileSync(join(source, "note.md"), "utf8"), "kept\n", "the source is not modified");

    const second = await runSandbox({ profile, source, command: "/bin/ls", args: ["-1"] });
    assert.equal(second.status, "ok");
    assert.equal(second.stdout, "note.md\n", "the next run sees only the source snapshot");
  } finally {
    temp.restore();
    rmSync(source, { recursive: true, force: true });
  }
});
