// acc-029-workflow-packs-10: a consumer defines a pack with the public manifest and schema, and an invalid field is reported at its exact location.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WorkflowPackLock, WorkflowPackStep } from "../../src/contracts/task.ts";
import { buildWorkflowPackLock, parseWorkflowPackLock, verifyWorkflowPackLock } from "../../src/packs/workflow-lock.ts";
import { runWorkflowPack, type WorkflowStepResult } from "../../src/packs/workflow-run.ts";
import { parseWorkflowPackManifest } from "../../src/packs/workflow.ts";

const read = (name: string): string =>
  readFileSync(new URL(`../fixtures/workflow-packs/custom/${name}`, import.meta.url), "utf8");

const manifest = parseWorkflowPackManifest(JSON.parse(read("manifest.json"))).manifest!;
const lock = JSON.parse(read("manifest.lock.json")) as WorkflowPackLock;
const expected = JSON.parse(read("expected.json")) as {
  success: boolean;
  outputs: { id: string; refs: string[]; evidence: string[] }[];
};

/** A temporary site root. */
async function root(): Promise<string> {
  return mkdtemp(join(tmpdir(), "mizzen-workflow-"));
}

/** The executor the documentation describes. */
function executor(step: WorkflowPackStep): WorkflowStepResult {
  return step.id === "outline"
    ? { outputs: { "topic-outline": "outline:onboarding" }, evidence: ["source-span:docs/onboarding.md:1-12"] }
    : {
        outputs: { "draft-proposal": "draft:onboarding" },
        evidence: ["source-span:docs/onboarding.md:1-12", "diff:onboarding"],
      };
}

test("a consumer pack validates, locks, and produces the documented output", async () => {
  assert.equal(manifest.id, "acme/onboarding");
  assert.deepEqual(parseWorkflowPackLock(lock).problems, []);
  assert.deepEqual(buildWorkflowPackLock(manifest), lock);
  assert.deepEqual(verifyWorkflowPackLock(manifest, lock), []);

  const dir = await root();
  try {
    const result = await runWorkflowPack({
      root: dir,
      manifest,
      lock,
      parameters: { topic: "first-deploy", outline: "docs/onboarding.md" },
      snapshot: "2".repeat(64),
      taskKey: "acme-onboarding-first-deploy",
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 0,
      execute: executor,
      checks: { outline: "passed", "docs-check": "passed" },
    });
    assert.deepEqual(result.problems, []);
    assert.equal(result.success, expected.success);
    assert.deepEqual(
      result.outputs.map((output) => ({ id: output.id, refs: output.refs, evidence: output.evidence })),
      expected.outputs,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an invalid field is reported at its exact location", () => {
  const invalid = parseWorkflowPackManifest(JSON.parse(read("invalid.json")));
  assert.equal(invalid.manifest, undefined);
  assert.deepEqual(
    invalid.problems.map((problem) => [problem.path, problem.code]),
    [["/steps/1/retry", "workflow.schema"]],
  );
  assert.match(invalid.problems[0]?.message ?? "", /must NOT have additional properties/);
});
