/**
 * Determinism, export, and recovery on the release candidate: two builds and two exports of the same input are
 * byte-identical, a crashed durable task resumes from its last healthy checkpoint and replays without repeating a step,
 * and an edit transaction rolls back only the files it wrote while a later independent edit survives.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runDurableTask, type DurableStepDefinition } from "../src/tasks/durable-run.ts";
import { durableStatePath, readDurableStateFile } from "../src/tasks/durable-store.ts";
import { sealDurableState, startDurableTask } from "../src/tasks/durable.ts";
import { sha256 } from "../src/data/lock.ts";
import { registered } from "./tasks-fixture.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BIN = join(ROOT, "bin/mizzen.ts");
const THEME = join(ROOT, "fixtures/compat-0.2/theme");

function tree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

function cli(cwd: string, args: readonly string[]): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8" });
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

function hashes(root: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else found[relative(root, path).split("\\").join("/")] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  walk(root);
  return found;
}

function hash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

test("two builds and two exports of the same input are byte-identical", () => {
  const parent = mkdtempSync(join(tmpdir(), "release-deterministic-"));
  try {
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": "title: Deterministic\nurl: https://example.test\nasOf: 2026-12-01\n",
      "index.md": "---\ntitle: Home\n---\n\n# Home\n\nHello.\n",
      "guide/install.md": "---\ntitle: Install\n---\n\n# Install\n\nRun it.\n",
    });
    for (const [name, args] of [
      ["build", ["build", site, "--out", join(parent, "build-one"), "--theme", THEME, "--as-of", "2026-12-01"]],
      ["build-two", ["build", site, "--out", join(parent, "build-two"), "--theme", THEME, "--as-of", "2026-12-01"]],
    ] as const) {
      const result = cli(parent, args);
      assert.equal(result.code, 0, `${name}: ${result.stderr}`);
    }
    assert.deepEqual(hashes(join(parent, "build-two")), hashes(join(parent, "build-one")));

    for (const name of ["one", "two"]) {
      const result = cli(parent, ["export", site, "--out", join(parent, `export-${name}`), "--theme", THEME, "--as-of", "2026-12-01"]);
      assert.equal(result.code, 0, `export ${name}: ${result.stderr}`);
    }
    assert.deepEqual(hashes(join(parent, "export-two")), hashes(join(parent, "export-one")));
    assert.equal(readFileSync(join(parent, "export-one/book.pdf")).subarray(0, 5).toString(), "%PDF-");
    console.log("determinism: two builds and two exports are byte-identical");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a crashed durable task resumes from its last healthy checkpoint and replays without repeating a step", async () => {
  const root = mkdtempSync(join(tmpdir(), "release-durable-"));
  try {
    const started = startDurableTask(registered(), "policy-v1");
    assert.deepEqual(started.problems, []);
    assert.ok(started.state);
    let now = 0;
    const clock = (): number => (now += 10);
    const plan: DurableStepDefinition[] = [
      { id: "compile", run: () => sha256("context") },
      { id: "verify", run: () => { throw new Error("connection dropped"); } },
      { id: "receipt", run: () => sha256("receipt") },
    ];
    const crashed = await runDurableTask({ root, state: started.state, plan, owner: "agent-writer", leaseTtlMs: 60_000, nowMs: clock });
    assert.equal(crashed.problems[0]?.code, "durable.step-failed");
    assert.deepEqual(crashed.applied, ["compile"]);

    const stored = await readDurableStateFile(durableStatePath(root, started.state.taskId));
    assert.deepEqual(stored.problems, []);
    assert.equal(stored.state?.step, 1, "the last healthy checkpoint was not kept");
    assert.equal(stored.state?.checkpoint?.id, "compile");

    const resumed = await runDurableTask({
      root,
      state: stored.state!,
      plan: [
        { id: "compile", run: () => sha256("wrong") },
        { id: "verify", run: () => sha256("proof") },
        { id: "receipt", run: () => sha256("receipt") },
      ],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: clock,
    });
    assert.deepEqual(resumed.problems, []);
    assert.deepEqual(resumed.skipped, ["compile"]);
    assert.deepEqual(resumed.applied, ["verify", "receipt"]);
    assert.equal(resumed.state?.status, "done");

    // A finished task is terminal: a replay is refused and applies nothing, so its receipt stays the recorded one.
    const replay = await runDurableTask({
      root,
      state: sealDurableState(resumed.state!),
      plan,
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: clock,
    });
    assert.equal(replay.problems[0]?.code, "durable.terminal");
    assert.deepEqual(replay.applied, []);
    const finalState = await readDurableStateFile(durableStatePath(root, started.state.taskId));
    assert.deepEqual(finalState.state?.receipt?.steps.map((step) => step.id), ["compile", "verify", "receipt"]);
    console.log("recovery: a crash resumes from the checkpoint and a terminal replay applies no step");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an edit transaction rolls back the files it wrote and preserves a later independent edit", () => {
  const root = mkdtempSync(join(tmpdir(), "release-rollback-"));
  try {
    tree(root, { "docs/a.md": "# A\n", "docs/b.md": "# B\n" });
    const files = { "docs/a.md": hash("# A\n"), "docs/b.md": hash("# B\n") };
    const span = (file: string, line: number, column: number, endColumn: number, expected: string, replacement: string) => ({
      file,
      patches: [{ span: { file, line, column, endLine: line, endColumn }, expected, replacement, beforeHash: files[file as keyof typeof files] }],
    });
    const transaction = join(root, "transaction.json");
    writeFileSync(transaction, `${JSON.stringify({
      version: 1,
      task: { id: "release-rollback" },
      snapshot: { files },
      patches: [
        span("docs/a.md", 1, 3, 3, "A", "AA"),
        span("docs/b.md", 1, 3, 3, "B", "BB"),
      ],
    }, null, 2)}\n`);
    const receipt = `${transaction}.receipt.json`;
    const applied = cli(root, ["edit", "transaction", transaction, root, "--format", "json"]);
    assert.equal(applied.code, 0, applied.stderr);
    assert.ok(existsSync(receipt), "the transaction wrote no receipt");
    assert.equal(readFileSync(join(root, "docs/a.md"), "utf8"), "# AA\n");

    writeFileSync(join(root, "docs/b.md"), "# independent\n");
    const rolledBack = cli(root, ["edit", "rollback", receipt, root, "--format", "json"]);
    assert.equal(rolledBack.code, 0, rolledBack.stderr);
    const report = JSON.parse(rolledBack.stdout) as { restored: string[]; preserved: string[] };
    assert.deepEqual(report.restored, ["docs/a.md"]);
    assert.deepEqual(report.preserved, ["docs/b.md"]);
    assert.equal(readFileSync(join(root, "docs/a.md"), "utf8"), "# A\n");
    assert.equal(readFileSync(join(root, "docs/b.md"), "utf8"), "# independent\n");
    console.log("rollback: only the transaction's files are restored");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
