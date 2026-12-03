// acc-029-workflow-packs: an installed custom pack runs uninterrupted and through a controlled interruption, and acc-029-workflow-packs-12 checks that outputs, proof, policy, and receipt agree across the resumed and replayed runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WorkflowPackLock, WorkflowPackManifest, WorkflowPackStep } from "../../src/contracts/task.ts";
import { discoverWorkflowPacks } from "../../src/packs/workflow-discovery.ts";
import { readWorkflowRecord, runWorkflowPack, type WorkflowStepResult } from "../../src/packs/workflow-run.ts";
import { readDurableTask } from "../../src/tasks/durable-recovery.ts";
import { taskIdOf } from "../../src/tasks/identity.ts";

const customBase = new URL("../fixtures/workflow-packs/custom/", import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, customBase), "utf8");
const lock = JSON.parse(read("manifest.lock.json")) as WorkflowPackLock;
const snapshot = "4".repeat(64);
const parameters = { topic: "first-deploy", outline: "docs/onboarding.md" };
const taskKey = "installed-custom-pack";

/** A temporary site root. */
async function root(): Promise<string> {
  return mkdtemp(join(tmpdir(), "mizzen-workflow-e2e-"));
}

/** Installs the custom manifest into a site root's conventional pack folder. */
async function install(dir: string): Promise<void> {
  const folder = join(dir, ".mizzen", "workflow-packs");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "acme-onboarding.json"), read("manifest.json"));
}

/** The pack as an installed local pack, found without the shipped list. */
async function installed(dir: string): Promise<WorkflowPackManifest> {
  await install(dir);
  const found = await discoverWorkflowPacks({ root: dir, builtins: false });
  assert.deepEqual(found.problems, []);
  assert.deepEqual(found.packs.map((pack) => [pack.manifest.id, pack.source]), [["acme/onboarding", "local"]]);
  return found.packs[0]!.manifest;
}

/** The executor a host implements; `fail` stops one step before its checkpoint. */
function executor(recorded: string[], fail?: string) {
  return (step: WorkflowPackStep): WorkflowStepResult => {
    recorded.push(step.id);
    if (step.id === fail) throw new Error("the process stopped");
    return step.id === "outline"
      ? { outputs: { "topic-outline": "outline:onboarding" }, evidence: ["source-span:docs/onboarding.md:1-12"] }
      : {
          outputs: { "draft-proposal": "draft:onboarding" },
          evidence: ["source-span:docs/onboarding.md:1-12", "diff:onboarding"],
        };
  };
}

/** One run of the installed pack. */
async function run(
  manifest: WorkflowPackManifest,
  dir: string,
  recorded: string[],
  extra: Record<string, unknown> = {},
): Promise<Awaited<ReturnType<typeof runWorkflowPack>>> {
  return runWorkflowPack({
    root: dir,
    manifest,
    lock,
    parameters,
    snapshot,
    taskKey,
    owner: "agent-writer",
    leaseTtlMs: 60_000,
    nowMs: () => 0,
    execute: executor(recorded),
    checks: { outline: "passed", "docs-check": "passed" },
    ...extra,
  });
}

test("an installed custom pack survives a crash, resumes, and replays to the same proof", async () => {
  const interrupted = await root();
  const uninterrupted = await root();
  const replay = await root();
  const manifest = await installed(interrupted);
  try {
    const crashing = executor([], "draft");
    const stopped = await runWorkflowPack({
      root: interrupted,
      manifest,
      lock,
      parameters,
      snapshot,
      taskKey,
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 0,
      execute: crashing,
      checks: { outline: "passed", "docs-check": "passed" },
    });
    assert.equal(stopped.success, false);
    assert.equal(stopped.state?.step, 1);
    assert.deepEqual(stopped.applied, ["outline"]);
    assert.ok(stopped.problems.some((problem) => problem.code === "durable.step-failed"));

    const saved = await readDurableTask(interrupted, taskIdOf(taskKey));
    assert.deepEqual(saved.problems, []);
    assert.ok(saved.state);

    const resumedCalls: string[] = [];
    const resumed = await run(manifest, interrupted, resumedCalls, { state: saved.state });
    assert.deepEqual(resumed.problems, []);
    assert.equal(resumed.success, true);
    assert.deepEqual(resumedCalls, ["draft"]);
    assert.deepEqual(resumed.applied, ["draft"]);
    assert.deepEqual(resumed.skipped, ["outline"]);

    const cleanCalls: string[] = [];
    const clean = await run(manifest, uninterrupted, cleanCalls);
    assert.deepEqual(clean.problems, []);
    assert.equal(clean.success, true);
    assert.deepEqual(cleanCalls, ["outline", "draft"]);

    const replayCalls: string[] = [];
    const replayed = await run(manifest, replay, replayCalls);
    assert.deepEqual(replayCalls, ["outline", "draft"]);

    // Outputs, proof, policy, and receipt agree across the resumed, uninterrupted, and replayed runs.
    assert.deepEqual(resumed.outputs, clean.outputs);
    assert.deepEqual(resumed.outputs, replayed.outputs);
    assert.deepEqual(resumed.acceptance, clean.acceptance);
    assert.deepEqual(resumed.acceptance, replayed.acceptance);
    assert.deepEqual(
      resumed.acceptance.map((criterion) => criterion.outcome),
      ["proved", "proved"],
    );
    assert.equal(resumed.state?.policy, clean.state?.policy);
    assert.equal(resumed.state?.policy, replayed.state?.policy);
    assert.equal(resumed.receipt, clean.receipt);
    assert.equal(resumed.receipt, replayed.receipt);
    assert.equal(resumed.resultsDigest, clean.resultsDigest);
    assert.equal(resumed.resultsDigest, replayed.resultsDigest);

    const resumedRecord = await readWorkflowRecord(interrupted, resumed.taskId);
    const cleanRecord = await readWorkflowRecord(uninterrupted, clean.taskId);
    assert.deepEqual(resumedRecord.problems, []);
    assert.deepEqual(cleanRecord.problems, []);
    assert.deepEqual(resumedRecord.record?.steps, cleanRecord.record?.steps);
  } finally {
    await rm(interrupted, { recursive: true, force: true });
    await rm(uninterrupted, { recursive: true, force: true });
    await rm(replay, { recursive: true, force: true });
  }
});
