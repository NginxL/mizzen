// acc-029-workflow-packs-8: the incident workflow turns a synthetic redacted incident into troubleshooting and workaround proposals with evidence links, and records the required approval before it proposes publication.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WorkflowPackManifest, WorkflowPackStep } from "../../src/contracts/task.ts";
import { INCIDENT_PACK } from "../../src/packs/workflow-builtin.ts";
import { buildWorkflowPackLock } from "../../src/packs/workflow-lock.ts";
import { runWorkflowPack, type WorkflowStepResult } from "../../src/packs/workflow-run.ts";
import { parseWorkflowPackManifest } from "../../src/packs/workflow.ts";

interface Incident {
  id: string;
  service: string;
  summary: string;
  redacted: boolean;
  removed: string[];
  evidence: string[];
}

const incident = JSON.parse(
  readFileSync(new URL("../fixtures/workflow-packs/incident/incident.json", import.meta.url), "utf8"),
) as Incident;
const pack = parseWorkflowPackManifest(INCIDENT_PACK).manifest! as WorkflowPackManifest;

/** A temporary site root. */
async function root(): Promise<string> {
  return mkdtemp(join(tmpdir(), "mizzen-workflow-"));
}

/** The executor a real incident tool would implement. */
function executor(step: WorkflowPackStep): WorkflowStepResult {
  const links = incident.evidence.map((ref) => `evidence-link:${ref}`);
  switch (step.id) {
    case "redact":
      return {
        outputs: { "redacted-incident": `incident:${incident.id}:redacted` },
        evidence: [`redaction-report:${incident.removed.length}-fields`],
      };
    case "troubleshoot":
      return { outputs: { troubleshooting: `guide:${incident.id}` }, evidence: links };
    case "workaround":
      return {
        outputs: { workaround: `workaround:${incident.id}` },
        evidence: [...links, `workaround-proposal:${incident.service}`],
      };
    default:
      return {
        outputs: { "publish-proposal": `publish:${incident.id}` },
        evidence: [...links, "approval:recorded"],
      };
  }
}

/** Options for one incident run. */
function options(
  dir: string,
  taskKey: string,
  extra: Record<string, unknown> = {},
): Parameters<typeof runWorkflowPack>[0] {
  return {
    root: dir,
    manifest: pack,
    lock: buildWorkflowPackLock(pack),
    parameters: {
      incident: "test/fixtures/workflow-packs/incident/incident.json",
      service: incident.service,
      reporter: "on-call@example.test",
    },
    snapshot: "f".repeat(64),
    taskKey,
    owner: "agent-writer",
    leaseTtlMs: 60_000,
    nowMs: () => 0,
    execute: executor,
    checks: { redaction: "passed", evidence: "passed", approval: "passed" },
    ...extra,
  };
}

test("the shipped incident pack needs approval and links its evidence", () => {
  assert.equal(pack.id, "incident-docs");
  assert.deepEqual(pack.policy, { approval: "human" });
  assert.equal(pack.steps.find((step) => step.uses.startsWith("publish."))?.id, "publish");
  assert.deepEqual(
    pack.acceptance.map((criterion) => [criterion.id, criterion.check ?? "review"]),
    [
      ["redaction", "redaction"],
      ["evidence", "evidence"],
      ["publication", "review"],
    ],
  );
});

test("without approval the run stops before it proposes publication", async () => {
  const dir = await root();
  try {
    const result = await runWorkflowPack(options(dir, "incident-unapproved"));
    assert.equal(result.success, false);
    assert.equal(result.state?.step, 3);
    assert.deepEqual(result.applied, ["redact", "troubleshoot", "workaround"]);
    assert.deepEqual(
      result.outputs.map((output) => output.id),
      ["redacted-incident", "troubleshooting", "workaround", "publish-proposal"],
    );
    assert.deepEqual(result.outputs.find((output) => output.id === "publish-proposal")?.refs, []);
    assert.ok(result.problems.some((problem) => problem.message.includes("approved review")));
    assert.ok(
      result.outputs
        .find((output) => output.id === "troubleshooting")
        ?.evidence.includes("evidence-link:trace:inc-2026-014"),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an approved review lets the run propose publication with its evidence", async () => {
  const dir = await root();
  try {
    const result = await runWorkflowPack(options(dir, "incident-approved", { approval: "approved" }));
    assert.deepEqual(result.problems, []);
    assert.equal(result.success, true);
    assert.deepEqual(result.applied, ["redact", "troubleshoot", "workaround", "publish"]);
    assert.deepEqual(
      result.acceptance.map((criterion) => [criterion.id, criterion.outcome]),
      [
        ["redaction", "proved"],
        ["evidence", "proved"],
        ["publication", "proved"],
      ],
    );
    const published = result.outputs.find((output) => output.id === "publish-proposal");
    assert.deepEqual(published?.refs, [`publish:${incident.id}`]);
    assert.ok(published?.evidence.includes("approval:recorded"));
    assert.ok(published?.evidence.includes("evidence-link:log:gateway-7f9c:redacted"));
    assert.equal(JSON.stringify(result.outputs).includes("on-call@example.test"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
