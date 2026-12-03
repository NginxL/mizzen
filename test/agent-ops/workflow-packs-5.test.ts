// acc-029-workflow-packs-5: every declared output names the evidence it needs and every acceptance criterion names its proof, so finishing the last step without proof is not a successful workflow.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WorkflowPackLock, WorkflowPackManifest, WorkflowPackStep } from "../../src/contracts/task.ts";
import { runWorkflowPack, type WorkflowStepResult } from "../../src/packs/workflow-run.ts";
import { parseWorkflowPackManifest, workflowPackDigest } from "../../src/packs/workflow.ts";
import { buildWorkflowPackLock } from "../../src/packs/workflow-lock.ts";

const fixture = JSON.parse(
  readFileSync(new URL("../fixtures/workflow-packs/manifest.json", import.meta.url), "utf8"),
) as Record<string, any>;
const manifest = parseWorkflowPackManifest(fixture).manifest!;
const lock = JSON.parse(
  readFileSync(new URL("../fixtures/workflow-packs/manifest.lock.json", import.meta.url), "utf8"),
) as WorkflowPackLock;
const snapshot = "c".repeat(64);

/** A temporary site root. */
async function root(): Promise<string> {
  return mkdtemp(join(tmpdir(), "mizzen-workflow-"));
}

/** A lock for a manifest derived in this test. */
function lockOf(value: WorkflowPackManifest): WorkflowPackLock {
  assert.ok(workflowPackDigest(value));
  return buildWorkflowPackLock(value);
}

/** The standard two-step executor; `evidence` overrides what the first step returns. */
function executor(
  evidence: (step: WorkflowPackStep) => readonly string[] = (step) =>
    step.id === "read" ? ["source-span:docs/install.md:1-20"] : ["source-span:docs/install.md:1-20", "diff:install"],
): (step: WorkflowPackStep) => WorkflowStepResult {
  return (step) => ({
    outputs: step.id === "read" ? { "guide-outline": "outline:install" } : { "guide-proposal": "diff:install" },
    evidence: evidence(step),
  });
}

/** Options for one run with the standard checks passed. */
function options(
  dir: string,
  extra: Record<string, unknown> = {},
): Parameters<typeof runWorkflowPack>[0] {
  return {
    root: dir,
    manifest,
    lock,
    parameters: { guide: "docs/install.md" },
    snapshot,
    taskKey: "proof-run",
    owner: "agent-writer",
    leaseTtlMs: 60_000,
    nowMs: () => 0,
    execute: executor(),
    checks: { outline: "passed", "docs-build": "passed" },
    ...extra,
  };
}

test("a run with every evidence kind and every check proved reports success", async () => {
  const dir = await root();
  try {
    const result = await runWorkflowPack(options(dir));
    assert.deepEqual(result.problems, []);
    assert.equal(result.success, true);
    assert.deepEqual(result.acceptance, [
      { id: "outline", outcome: "proved" },
      { id: "build", outcome: "proved" },
    ]);
    assert.deepEqual(result.outputs[0]?.evidence, ["source-span:docs/install.md:1-20"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("finishing the last step without a proved check is not a workflow success", async () => {
  const dir = await root();
  try {
    const result = await runWorkflowPack(options(dir, { checks: { outline: "passed", "docs-build": "failed" } }));
    assert.equal(result.state?.status, "done");
    assert.ok(result.receipt);
    assert.equal(result.success, false);
    assert.deepEqual(result.acceptance, [
      { id: "outline", outcome: "proved" },
      { id: "build", outcome: "failed" },
    ]);
    assert.deepEqual(
      result.problems.map((problem) => `${problem.code} ${problem.path}`),
      ["workflow.acceptance /acceptance/1"],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a declared output without its evidence kind fails the workflow", async () => {
  const dir = await root();
  try {
    const result = await runWorkflowPack(
      options(dir, { execute: executor((step) => (step.id === "read" ? ["diff:install"] : ["diff:install"])) }),
    );
    assert.equal(result.state?.status, "done");
    assert.equal(result.success, false);
    assert.deepEqual(
      result.problems.map((problem) => `${problem.code} ${problem.path}`),
      ["workflow.evidence-missing /outputs/0/evidence", "workflow.evidence-missing /outputs/1/evidence"],
    );
    assert.ok(result.problems[0]?.message.includes("guide-outline"));
    assert.ok(result.problems[0]?.message.includes("source-span"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a review criterion is proved only by an approved human decision", async () => {
  const dir = await root();
  try {
    const reviewed = structuredClone(fixture);
    reviewed.acceptance[0] = { id: "outline", statement: "A person approves the outline.", review: true };
    const reviewedManifest = parseWorkflowPackManifest(reviewed).manifest!;

    const missing = await runWorkflowPack(
      options(dir, { manifest: reviewedManifest, lock: lockOf(reviewedManifest) }),
    );
    assert.equal(missing.success, false);
    assert.deepEqual(missing.acceptance, [
      { id: "outline", outcome: "needs-review" },
      { id: "build", outcome: "proved" },
    ]);
    assert.deepEqual(missing.problems.map((problem) => problem.path), ["/acceptance/0"]);

    const rejected = await runWorkflowPack(
      options(dir, { manifest: reviewedManifest, lock: lockOf(reviewedManifest), approval: "rejected" }),
    );
    assert.equal(rejected.success, false);
    assert.equal(rejected.acceptance[0]?.outcome, "failed");

    const approved = await runWorkflowPack(
      options(dir, { manifest: reviewedManifest, lock: lockOf(reviewedManifest), approval: "approved" }),
    );
    assert.deepEqual(approved.problems, []);
    assert.equal(approved.success, true);
    assert.equal(approved.acceptance[0]?.outcome, "proved");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
