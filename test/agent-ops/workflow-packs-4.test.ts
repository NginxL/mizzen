// acc-029-workflow-packs-4: every step binds its declared inputs, tool, budget, outputs, and checkpoint, and a resume runs only the remaining steps while preserving the verified outputs of completed ones.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WorkflowPackLock, WorkflowPackManifest } from "../../src/contracts/task.ts";
import { readDurableTask } from "../../src/tasks/durable-recovery.ts";
import { taskIdOf } from "../../src/tasks/identity.ts";
import {
  readWorkflowRecord,
  runWorkflowPack,
  stepDigest,
  workflowResultsPath,
  writeWorkflowRecord,
  type WorkflowRunOptions,
  type WorkflowStepContext,
  type WorkflowStepResult,
} from "../../src/packs/workflow-run.ts";
import { parseWorkflowPackManifest, workflowPackDigest } from "../../src/packs/workflow.ts";

const fixture = JSON.parse(
  readFileSync(new URL("../fixtures/workflow-packs/manifest.json", import.meta.url), "utf8"),
) as Record<string, any>;
const manifest = (() => {
  const parsed = parseWorkflowPackManifest(fixture);
  assert.ok(parsed.manifest);
  return parsed.manifest;
})() as WorkflowPackManifest;
const lock = JSON.parse(
  readFileSync(new URL("../fixtures/workflow-packs/manifest.lock.json", import.meta.url), "utf8"),
) as WorkflowPackLock;
const snapshot = "b".repeat(64);
const parameters = { guide: "docs/install.md", token: "hunter2" };

/** A temporary site root. */
async function root(): Promise<string> {
  return mkdtemp(join(tmpdir(), "mizzen-workflow-"));
}

/** The executor a run uses; `calls` counts each step and `fail` stops one. */
function executor(options: { fail?: string } = {}): {
  calls: string[];
  contexts: WorkflowStepContext[];
  execute: (step: any, context: WorkflowStepContext) => WorkflowStepResult;
} {
  const calls: string[] = [];
  const contexts: WorkflowStepContext[] = [];
  return {
    calls,
    contexts,
    execute: (step, context) => {
      calls.push(step.id);
      contexts.push(context);
      if (options.fail === step.id) throw new Error("the process stopped");
      switch (step.id) {
        case "read":
          return { outputs: { "guide-outline": "outline:install" }, evidence: ["source-span:docs/install.md:1-20"] };
        default:
          return { outputs: { "guide-proposal": "diff:install" }, evidence: ["source-span:docs/install.md:1-20", "diff:install"] };
      }
    },
  };
}

/** The options one run needs. */
function options(
  rootDir: string,
  runner: ReturnType<typeof executor>,
  extra: Partial<WorkflowRunOptions> = {},
): WorkflowRunOptions {
  return {
    root: rootDir,
    manifest,
    lock,
    parameters,
    snapshot,
    taskKey: "install-guide-run",
    owner: "agent-writer",
    leaseTtlMs: 60_000,
    nowMs: () => 0,
    execute: runner.execute,
    checks: { outline: "passed", "docs-build": "passed" },
    ...extra,
  };
}

test("a full run applies every step once and keeps a sealed record", async () => {
  const dir = await root();
  try {
    const runner = executor();
    const result = await runWorkflowPack(options(dir, runner));
    assert.deepEqual(result.problems, []);
    assert.equal(result.success, true);
    assert.deepEqual(result.applied, ["read", "propose"]);
    assert.deepEqual(result.skipped, []);
    assert.equal(result.state?.status, "done");
    assert.equal(result.state?.step, 2);
    assert.ok(result.receipt);
    assert.match(result.resultsDigest ?? "", /^[0-9a-f]{64}$/);
    assert.deepEqual(result.outputs, [
      { id: "guide-outline", refs: ["outline:install"], evidence: ["source-span:docs/install.md:1-20"] },
      {
        id: "guide-proposal",
        refs: ["diff:install"],
        evidence: ["source-span:docs/install.md:1-20", "diff:install"],
      },
    ]);
    assert.deepEqual(runner.calls, ["read", "propose"]);
    // The step sees only the inputs it declares, and never an unredacted secret.
    assert.deepEqual(runner.contexts[0]?.parameters, { guide: "docs/install.md" });
    assert.deepEqual(runner.contexts[1]?.parameters, { guide: "docs/install.md", channel: "stable" });
    assert.deepEqual(runner.contexts[1]?.redacted, { guide: "docs/install.md", channel: "stable" });

    const record = await readWorkflowRecord(dir, result.taskId);
    assert.deepEqual(record.problems, []);
    assert.deepEqual(record.record?.steps.map((step) => step.id), ["read", "propose"]);
    assert.equal(
      record.record?.steps[0]?.digest,
      stepDigest({ outputs: { "guide-outline": "outline:install" }, evidence: ["source-span:docs/install.md:1-20"] }),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a resume runs only the remaining step and preserves the completed step's outputs", async () => {
  const interrupted = await root();
  const clean = await root();
  try {
    const first = executor({ fail: "propose" });
    const stopped = await runWorkflowPack(options(interrupted, first));
    assert.equal(stopped.success, false);
    assert.deepEqual(stopped.applied, ["read"]);
    assert.equal(stopped.state?.step, 1);
    assert.ok(stopped.problems.some((problem) => problem.code === "durable.step-failed"));
    assert.deepEqual(first.calls, ["read", "propose"]);

    const saved = await readDurableTask(interrupted, taskIdOf("install-guide-run"));
    assert.deepEqual(saved.problems, []);
    assert.ok(saved.state);

    const second = executor();
    const resumed = await runWorkflowPack(options(interrupted, second, { state: saved.state }));
    assert.deepEqual(resumed.problems, []);
    assert.equal(resumed.success, true);
    assert.deepEqual(resumed.applied, ["propose"]);
    assert.deepEqual(resumed.skipped, ["read"]);
    assert.deepEqual(second.calls, ["propose"]);
    assert.deepEqual(resumed.outputs[0], {
      id: "guide-outline",
      refs: ["outline:install"],
      evidence: ["source-span:docs/install.md:1-20"],
    });

    const uninterrupted = await runWorkflowPack(options(clean, executor()));
    assert.equal(uninterrupted.success, true);
    assert.deepEqual(resumed.outputs, uninterrupted.outputs);
    assert.equal(resumed.receipt, uninterrupted.receipt);
    assert.equal(resumed.resultsDigest, uninterrupted.resultsDigest);
  } finally {
    await rm(interrupted, { recursive: true, force: true });
    await rm(clean, { recursive: true, force: true });
  }
});

test("a run record that disagrees with its checkpoint is refused before any remaining step", async () => {
  const dir = await root();
  try {
    const stopped = await runWorkflowPack(options(dir, executor({ fail: "propose" })));
    const taskId = stopped.taskId;
    const saved = await readDurableTask(dir, taskId);
    assert.ok(saved.state);

    const path = workflowResultsPath(dir, taskId);
    const record = JSON.parse(await readText(path)) as Record<string, any>;
    record.steps[0].digest = "f".repeat(64);
    await writeWorkflowRecord(dir, record as any);

    const runner = executor();
    const resumed = await runWorkflowPack(options(dir, runner, { state: saved.state }));
    assert.equal(resumed.success, false);
    assert.deepEqual(resumed.applied, []);
    assert.deepEqual(runner.calls, []);
    assert.deepEqual(
      resumed.problems.map((problem) => `${problem.code} ${problem.path}`),
      ["workflow.record-mismatch /steps/0/digest"],
    );

    await writeWorkflowRecord(dir, (await readWorkflowRecord(dir, taskId)).record!);
    const changed = await runWorkflowPack(
      options(dir, executor(), { state: saved.state, parameters: { guide: "docs/install.md", channel: "next" } }),
    );
    assert.equal(changed.success, false);
    assert.ok(changed.problems.some((problem) => problem.code === "workflow.record-mismatch" && problem.path === "/parameters"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the lock and the parameters are checked before the first step", async () => {
  const dir = await root();
  try {
    const runner = executor();
    const unlocked = await runWorkflowPack(
      options(dir, runner, { lock: { ...lock, pack: { ...lock.pack, digest: "f".repeat(64) } } }),
    );
    assert.equal(unlocked.success, false);
    assert.deepEqual(unlocked.problems.map((problem) => problem.code), ["workflow.lock-digest"]);
    assert.deepEqual(runner.calls, []);

    const missing = await runWorkflowPack(options(dir, runner, { parameters: { token: "hunter2" } }));
    assert.deepEqual(missing.problems.map((problem) => problem.path), ["/values/guide"]);
    assert.deepEqual(runner.calls, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a step that produces an undeclared output is refused before its checkpoint", async () => {
  const dir = await root();
  try {
    const result = await runWorkflowPack(
      options(dir, {
        calls: [],
        contexts: [],
        execute: () => ({ outputs: { extra: "x" }, evidence: [] }),
      }),
    );
    assert.equal(result.success, false);
    assert.equal(result.state?.step, 0);
    assert.ok(result.problems.some((problem) => problem.code === "durable.step-failed"));
    assert.ok(result.problems.some((problem) => problem.message.includes("guide-outline")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a stale record for a changed manifest is refused", async () => {
  const dir = await root();
  try {
    const stopped = await runWorkflowPack(options(dir, executor({ fail: "propose" })));
    const saved = await readDurableTask(dir, stopped.taskId);
    assert.ok(saved.state);

    const changedManifest = (() => {
      const changed = structuredClone(fixture);
      changed.inputs[1].default = "next";
      const parsed = parseWorkflowPackManifest(changed);
      assert.ok(parsed.manifest);
      return parsed.manifest;
    })();
    const resumed = await runWorkflowPack(
      options(dir, executor(), {
        state: saved.state,
        manifest: changedManifest,
        lock: { ...lock, pack: { ...lock.pack, digest: workflowPackDigest(changedManifest) } },
      }),
    );
    assert.equal(resumed.success, false);
    assert.ok(resumed.problems.some((problem) => problem.code === "workflow.policy" || problem.code === "workflow.record-mismatch"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** Reads a UTF-8 file. */
async function readText(path: string): Promise<string> {
  return new TextDecoder().decode(await readFile(path));
}
