/**
 * #1787: a run works against an isolated temporary workspace, with a read-only source snapshot and a writable overlay.
 *
 * The source folder is never the run's working folder. A change exists only in the overlay until a caller reads it and
 * proposes it; a second run starts from the same clean snapshot.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runSandbox, removeSandboxWorkspace, type SandboxWorkspace } from "../../src/runtime/sandbox.ts";

const profile = {
  version: 1,
  filesystem: { read: ["**"], write: ["**"] },
  network: { allow: [] },
  env: [],
  limits: { cpuMs: 5_000, memoryMb: 256, diskMb: 16, processes: 16, deadlineMs: 5_000, outputBytes: 8_192 },
} as const;

function sourceFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-1787-source-"));
  writeFileSync(join(dir, "note.md"), "# original\n");
  return dir;
}

test("#1787 a run writes only into the overlay and leaves the source unchanged", async () => {
  const source = sourceFolder();
  let workspace: SandboxWorkspace | undefined;
  try {
    const result = await runSandbox({
      profile,
      source,
      keepWorkspace: true,
      command: "/bin/sh",
      args: ["-c", "printf '# proposal\\n' > proposal.md; cat note.md"],
    });
    workspace = result.workspace;
    assert.equal(result.status, "ok", result.stderr);
    assert.equal(result.stdout, "# original\n");
    assert.deepEqual(result.changed, ["proposal.md"]);
    assert.equal(readFileSync(join(source, "note.md"), "utf8"), "# original\n");
    assert.deepEqual(
      result.artifacts.map((artifact) => artifact.path),
      ["proposal.md"],
    );

    assert.ok(result.workspace !== undefined);
    assert.equal(readFileSync(join(result.workspace.overlay, "proposal.md"), "utf8"), "# proposal\n");
    assert.equal(statSync(result.workspace.snapshot).mode & 0o222, 0, "the snapshot grants no write bit");
    assert.equal(statSync(join(result.workspace.snapshot, "note.md")).mode & 0o222, 0, "snapshot files are read-only");
    assert.equal(existsSync(join(result.workspace.snapshot, "proposal.md")), false);
  } finally {
    rmSync(source, { recursive: true, force: true });
    if (workspace !== undefined) await removeSandboxWorkspace(workspace);
  }
});

test("#1787 two runs from one source produce the same snapshot digest", async () => {
  const source = sourceFolder();
  try {
    const first = await runSandbox({ profile, source, command: "/bin/echo", args: ["one"] });
    const second = await runSandbox({ profile, source, command: "/bin/echo", args: ["two"] });
    assert.ok(first.receipt !== undefined && second.receipt !== undefined);
    assert.equal(first.receipt.snapshot, second.receipt.snapshot);
    assert.equal(first.receipt.profile, second.receipt.profile);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});
