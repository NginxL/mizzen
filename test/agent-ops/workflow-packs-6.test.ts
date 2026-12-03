// acc-029-workflow-packs-6: the API-change pack plans SDK and documentation proposals from surface and behavior evidence, and a changed signature fixture produces verified proposals linked to their required checks.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WorkflowPackManifest, WorkflowPackStep } from "../../src/contracts/task.ts";
import { API_CHANGE_PACK } from "../../src/packs/workflow-builtin.ts";
import { buildWorkflowPackLock } from "../../src/packs/workflow-lock.ts";
import { runWorkflowPack, type WorkflowStepResult } from "../../src/packs/workflow-run.ts";
import { parseWorkflowPackManifest } from "../../src/packs/workflow.ts";

const surface = JSON.parse(
  readFileSync(new URL("../fixtures/workflow-packs/api-change/surface.json", import.meta.url), "utf8"),
) as {
  package: string;
  changed: { name: string; before: string; after: string; breaking: boolean }[];
};

/** The shipped pack, parsed and validated like any consumer manifest. */
const pack = (() => {
  const parsed = parseWorkflowPackManifest(API_CHANGE_PACK);
  assert.ok(parsed.manifest);
  return parsed.manifest;
})() as WorkflowPackManifest;

/** A temporary site root. */
async function root(): Promise<string> {
  return mkdtemp(join(tmpdir(), "mizzen-workflow-"));
}

/** The executor a real tool would implement: it plans from the changed signatures in the fixture. */
function executor(step: WorkflowPackStep): WorkflowStepResult {
  const names = surface.changed.map((change) => change.name);
  switch (step.id) {
    case "read-surface":
      return { outputs: { "surface-report": `surface:${surface.package}@2.0.0` }, evidence: names.map((name) => `surface-diff:${name}`) };
    case "propose-sdk":
      return {
        outputs: { "sdk-proposal": "proposal:sdk:2.0.0" },
        evidence: [...names.map((name) => `signature-diff:${name}`), `sdk-proposal:${surface.package}`],
      };
    default:
      if (step.id === "propose-docs") {
        return {
          outputs: { "docs-proposal": "proposal:docs:2.0.0" },
          evidence: [...names.map((name) => `signature-diff:${name}`), `docs-diff:${surface.package}`],
        };
      }
      return {
        outputs: { verification: "checks:sdk-build+docs-check" },
        evidence: ["check-report:sdk-build", "check-report:docs-check"],
      };
  }
}

test("the shipped API-change pack is a valid manifest with linked checks", () => {
  assert.equal(pack.id, "api-change");
  assert.deepEqual(pack.steps.map((step) => step.id), ["read-surface", "propose-sdk", "propose-docs", "verify"]);
  assert.deepEqual(
    pack.outputs.map((output) => [output.id, output.checks]),
    [
      ["surface-report", ["api-surface"]],
      ["sdk-proposal", ["sdk-build"]],
      ["docs-proposal", ["docs-check"]],
      ["verification", ["sdk-build", "docs-check"]],
    ],
  );
});

test("a changed signature fixture produces verified proposals linked to the required checks", async () => {
  const dir = await root();
  try {
    const result = await runWorkflowPack({
      root: dir,
      manifest: pack,
      lock: buildWorkflowPackLock(pack),
      parameters: { surface: "test/fixtures/workflow-packs/api-change/surface.json", package: surface.package },
      snapshot: "d".repeat(64),
      taskKey: "api-change-2.0.0",
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 0,
      execute: executor,
      checks: { "api-surface": "passed", "sdk-build": "passed", "docs-check": "passed" },
    });
    assert.deepEqual(result.problems, []);
    assert.equal(result.success, true);

    const sdk = result.outputs.find((output) => output.id === "sdk-proposal");
    assert.ok(sdk);
    assert.equal(sdk.refs[0], "proposal:sdk:2.0.0");
    assert.deepEqual(sdk.evidence.filter((ref) => ref.startsWith("signature-diff:")), [
      "signature-diff:parseWidget",
      "signature-diff:renderWidget",
    ]);
    assert.deepEqual(
      result.acceptance.map((criterion) => [criterion.id, criterion.outcome]),
      [
        ["surface", "proved"],
        ["sdk", "proved"],
        ["docs", "proved"],
      ],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failing SDK check leaves the proposals visible but unverified", async () => {
  const dir = await root();
  try {
    const result = await runWorkflowPack({
      root: dir,
      manifest: pack,
      lock: buildWorkflowPackLock(pack),
      parameters: { surface: "surface.json", package: surface.package },
      snapshot: "d".repeat(64),
      taskKey: "api-change-failing",
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 0,
      execute: executor,
      checks: { "api-surface": "passed", "sdk-build": "failed", "docs-check": "passed" },
    });
    assert.equal(result.success, false);
    assert.deepEqual(result.problems.map((problem) => problem.path), ["/acceptance/1"]);
    assert.equal(result.outputs.find((output) => output.id === "sdk-proposal")?.refs[0], "proposal:sdk:2.0.0");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
