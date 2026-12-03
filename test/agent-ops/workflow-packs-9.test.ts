// acc-029-workflow-packs-9: the release-preparation pack organizes version, changelog, migration, and documentation proposals, and every supplied release claim links to an executable acceptance case.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WorkflowClaim, WorkflowPackManifest, WorkflowPackStep } from "../../src/contracts/task.ts";
import { RELEASE_PREP_PACK } from "../../src/packs/workflow-builtin.ts";
import { buildWorkflowPackLock } from "../../src/packs/workflow-lock.ts";
import { runWorkflowPack, type WorkflowStepResult } from "../../src/packs/workflow-run.ts";
import { parseWorkflowPackManifest } from "../../src/packs/workflow.ts";

interface ReleaseFixture {
  version: string;
  package: string;
  claims: WorkflowClaim[];
}

const release = JSON.parse(
  readFileSync(new URL("../fixtures/workflow-packs/release/claims.json", import.meta.url), "utf8"),
) as ReleaseFixture;
const pack = parseWorkflowPackManifest(RELEASE_PREP_PACK).manifest! as WorkflowPackManifest;

/** A temporary site root. */
async function root(): Promise<string> {
  return mkdtemp(join(tmpdir(), "mizzen-workflow-"));
}

/** The executor a release tool would implement. */
function executor(step: WorkflowPackStep): WorkflowStepResult {
  switch (step.id) {
    case "plan-version":
      return { outputs: { "version-plan": `version:${release.version}` }, evidence: ["version-diff:0.2.8->0.2.9"] };
    case "plan-changelog":
      return { outputs: { "changelog-plan": `changelog:${release.version}` }, evidence: ["changelog-link:CHANGELOG.md"] };
    case "plan-migration":
      return { outputs: { "migration-plan": `migration:${release.version}` }, evidence: ["migration-plan:upgrade-0.2.9"] };
    case "plan-docs":
      return { outputs: { "docs-plan": `docs:${release.version}` }, evidence: ["docs-link:docs/workflow-packs"] };
    default:
      return {
        outputs: { "release-evidence": `evidence:${release.version}` },
        evidence: ["check-report:version", "check-report:changelog", "check-report:migration", "check-report:docs"],
      };
  }
}

/** Options for one release run. */
function options(
  dir: string,
  taskKey: string,
  claims: readonly WorkflowClaim[] = release.claims,
): Parameters<typeof runWorkflowPack>[0] {
  return {
    root: dir,
    manifest: pack,
    lock: buildWorkflowPackLock(pack),
    parameters: { version: release.version, package: release.package },
    snapshot: "1".repeat(64),
    taskKey,
    owner: "agent-writer",
    leaseTtlMs: 60_000,
    nowMs: () => 0,
    execute: executor,
    checks: { version: "passed", changelog: "passed", migration: "passed", docs: "passed" },
    claims,
  };
}

test("the shipped release pack pairs every claim kind with an executable check", () => {
  assert.equal(pack.id, "release-prep");
  assert.deepEqual(
    pack.acceptance.map((criterion) => criterion.check),
    ["version", "changelog", "migration", "docs"],
  );
  assert.deepEqual(pack.steps.map((step) => step.id), [
    "plan-version",
    "plan-changelog",
    "plan-migration",
    "plan-docs",
    "verify",
  ]);
});

test("every supplied release claim links to an executable acceptance case", async () => {
  const dir = await root();
  try {
    const result = await runWorkflowPack(options(dir, "release-0.2.9"));
    assert.deepEqual(result.problems, []);
    assert.equal(result.success, true);
    assert.deepEqual(
      result.claims.map((claim) => [claim.id, claim.linked]),
      release.claims.map((claim) => [claim.id, true]),
    );
    assert.equal(result.outputs.find((output) => output.id === "version-plan")?.refs[0], "version:0.2.9");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a claim with no acceptance case fails the run", async () => {
  const dir = await root();
  try {
    const result = await runWorkflowPack(
      options(dir, "release-unlinked", [
        release.claims[0]!,
        { id: "no-case", statement: "An unproved claim.", check: "not-a-check" },
      ]),
    );
    assert.equal(result.success, false);
    assert.deepEqual(result.problems.map((problem) => `${problem.code} ${problem.path}`), [
      "workflow.claim-unlinked /claims/1/check",
    ]);
    assert.deepEqual(
      result.claims.map((claim) => [claim.id, claim.linked]),
      [
        ["version-bump", true],
        ["no-case", false],
      ],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
