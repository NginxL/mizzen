// acc-029-workflow-packs-7: the documentation-migration pack combines import preview, fidelity, link repairs, and a target build, and unresolved content stays visible and fails any complete-migration claim.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WorkflowPackManifest, WorkflowPackStep } from "../../src/contracts/task.ts";
import { DOCS_MIGRATION_PACK } from "../../src/packs/workflow-builtin.ts";
import { buildWorkflowPackLock } from "../../src/packs/workflow-lock.ts";
import { runWorkflowPack, type WorkflowStepResult } from "../../src/packs/workflow-run.ts";
import { parseWorkflowPackManifest } from "../../src/packs/workflow.ts";

/** One migration report fixture. */
interface Migration {
  source: string;
  target: string;
  pages: number;
  migrated: string[];
  unresolved: string[];
  brokenLinks: string[];
}

const unresolved = JSON.parse(
  readFileSync(new URL("../fixtures/workflow-packs/docs-migration/unresolved.json", import.meta.url), "utf8"),
) as Migration;
const clean = JSON.parse(
  readFileSync(new URL("../fixtures/workflow-packs/docs-migration/clean.json", import.meta.url), "utf8"),
) as Migration;

const pack = parseWorkflowPackManifest(DOCS_MIGRATION_PACK).manifest! as WorkflowPackManifest;

/** A temporary site root. */
async function root(): Promise<string> {
  return mkdtemp(join(tmpdir(), "mizzen-workflow-"));
}

/** The executor a real importer would implement, reading one migration report. */
function executor(migration: Migration) {
  return (step: WorkflowPackStep): WorkflowStepResult => {
    switch (step.id) {
      case "preview":
        return {
          outputs: { "import-preview": `preview:${migration.target}` },
          evidence: [
            ...migration.migrated.map((page) => `import-preview:${page}`),
            ...migration.unresolved.map((page) => `unresolved:${page}`),
          ],
        };
      case "fidelity":
        return {
          outputs: { "fidelity-report": `fidelity:${migration.target}` },
          evidence: [...migration.unresolved.map((page) => `unresolved:${page}`), "fidelity:3/4-pages"],
        };
      case "repair-links":
        return {
          outputs: { "link-proposals": `links:${migration.brokenLinks.length}` },
          evidence: migration.brokenLinks.map((link) => `link-proposal:${link}`).concat("link-proposal:none"),
        };
      default:
        return {
          outputs: { "target-build": `build:${migration.target}` },
          evidence: [`build-report:${migration.target}`],
        };
    }
  };
}

/** The checks one migration report earns; unresolved content fails completeness. */
function checks(migration: Migration): Record<string, "passed" | "failed"> {
  return {
    preview: "passed",
    fidelity: "passed",
    links: "passed",
    "target-build": "passed",
    "content-complete": migration.unresolved.length === 0 ? "passed" : "failed",
  };
}

/** One run over a migration report. */
function options(dir: string, migration: Migration, taskKey: string): Parameters<typeof runWorkflowPack>[0] {
  return {
    root: dir,
    manifest: pack,
    lock: buildWorkflowPackLock(pack),
    parameters: { source: "docusaurus", target: migration.target },
    snapshot: "e".repeat(64),
    taskKey,
    owner: "agent-writer",
    leaseTtlMs: 60_000,
    nowMs: () => 0,
    execute: executor(migration),
    checks: checks(migration),
  };
}

test("the shipped migration pack previews, reports, repairs, and builds", () => {
  assert.equal(pack.id, "docs-migration");
  assert.deepEqual(pack.steps.map((step) => step.id), ["preview", "fidelity", "repair-links", "build-target"]);
  assert.deepEqual(
    pack.acceptance.map((criterion) => criterion.check),
    ["preview", "fidelity", "links", "content-complete", "target-build"],
  );
});

test("unresolved content stays visible and fails the complete-migration claim", async () => {
  const dir = await root();
  try {
    const result = await runWorkflowPack(options(dir, unresolved, "migration-unresolved"));
    assert.equal(result.success, false);
    assert.deepEqual(result.problems.map((problem) => problem.path), ["/acceptance/3"]);
    assert.equal(result.acceptance.find((criterion) => criterion.id === "complete-migration")?.outcome, "failed");
    const evidence = result.outputs.flatMap((output) => output.evidence);
    assert.ok(evidence.includes("unresolved:guides/old-setup.md"));
    assert.ok(result.outputs.find((output) => output.id === "link-proposals")?.evidence.includes("link-proposal:/docs/old-setup"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a fully migrated import reports a complete migration", async () => {
  const dir = await root();
  try {
    const result = await runWorkflowPack(options(dir, clean, "migration-clean"));
    assert.deepEqual(result.problems, []);
    assert.equal(result.success, true);
    assert.deepEqual(
      result.acceptance.map((criterion) => criterion.outcome),
      ["proved", "proved", "proved", "proved", "proved"],
    );
    assert.equal(
      result.outputs.flatMap((output) => output.evidence).some((ref) => ref.startsWith("unresolved:")),
      false,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
