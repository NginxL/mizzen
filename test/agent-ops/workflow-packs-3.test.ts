// acc-029-workflow-packs-3: parameters, the pinned snapshot, and resource requirements are checked before the first step, and a secret value never reaches a prompt, report, or diagnostic.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { WorkflowPackManifest } from "../../src/contracts/task.ts";
import {
  parseWorkflowParameters,
  REDACTED_VALUE,
  totalBudget,
  workflowPreflight,
} from "../../src/packs/workflow-params.ts";
import { parseWorkflowPackManifest } from "../../src/packs/workflow.ts";

const fixture = JSON.parse(
  readFileSync(new URL("../fixtures/workflow-packs/manifest.json", import.meta.url), "utf8"),
) as Record<string, any>;
const manifest = (() => {
  const parsed = parseWorkflowPackManifest(fixture);
  assert.ok(parsed.manifest);
  return parsed.manifest;
})() as WorkflowPackManifest;
const snapshot = "a".repeat(64);
const secret = "hunter2-do-not-print";

/** Every problem line, for a message that must not echo a value. */
function lines(problems: readonly { code: string; path: string; message: string }[]): string {
  return problems.map((problem) => `${problem.code} ${problem.path} ${problem.message}`).join("\n");
}

test("a valid run fills defaults and redacts secrets for prompts and reports", () => {
  const parsed = parseWorkflowParameters(manifest, { guide: "docs/install.md", token: secret });
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.parameters, {
    guide: "docs/install.md",
    channel: "stable",
    token: secret,
  });
  assert.deepEqual(parsed.redacted, {
    guide: "docs/install.md",
    channel: "stable",
    token: REDACTED_VALUE,
  });
  assert.equal(JSON.stringify(parsed.redacted).includes(secret), false);
  assert.equal(lines(parsed.problems).includes(secret), false);
});

test("an invalid parameter is reported at its value and never echoes a secret", () => {
  const missing = parseWorkflowParameters(manifest, { token: secret });
  assert.deepEqual(
    missing.problems.map((problem) => `${problem.code} ${problem.path}`),
    ["workflow.parameter-missing /values/guide"],
  );
  assert.equal(lines(missing.problems).includes(secret), false);

  const wrongType = parseWorkflowParameters(manifest, { guide: "docs/install.md", token: 7 });
  assert.deepEqual(
    wrongType.problems.map((problem) => `${problem.code} ${problem.path}`),
    ["workflow.parameter-type /values/token"],
  );
  assert.equal(lines(wrongType.problems).includes("7"), false);

  const unknown = parseWorkflowParameters(manifest, { guide: "docs/install.md", extra: "x" });
  assert.deepEqual(
    unknown.problems.map((problem) => `${problem.code} ${problem.path}`),
    ["workflow.parameter-unknown /values/extra"],
  );

  const outside = parseWorkflowParameters(manifest, { guide: "../etc/passwd" });
  assert.deepEqual(
    outside.problems.map((problem) => `${problem.code} ${problem.path}`),
    ["workflow.parameter-type /values/guide"],
  );

  const enumValue = parseWorkflowParameters(manifest, { guide: "docs/install.md", channel: "beta" });
  assert.deepEqual(
    enumValue.problems.map((problem) => `${problem.code} ${problem.path}`),
    ["workflow.parameter-enum /values/channel"],
  );
  assert.ok(enumValue.problems[0]?.message.includes("`stable`"));
});

test("preflight refuses an unpinned snapshot or too small a resource allowance", () => {
  const values = { guide: "docs/install.md" };
  const ready = workflowPreflight(manifest, values, {
    snapshot,
    resources: totalBudget(manifest),
  });
  assert.equal(ready.ready, true);
  assert.deepEqual(ready.problems, []);
  assert.deepEqual(totalBudget(manifest), { contextTokens: 5000, toolCalls: 5, timeMs: 180000 });

  const unpinned = workflowPreflight(manifest, values, { resources: totalBudget(manifest) });
  assert.deepEqual(
    unpinned.problems.map((problem) => `${problem.code} ${problem.path}`),
    ["workflow.snapshot /snapshot"],
  );

  const short = workflowPreflight(manifest, values, {
    snapshot,
    resources: { contextTokens: 1000, toolCalls: 4, timeMs: 180000 },
  });
  assert.deepEqual(
    short.problems.map((problem) => `${problem.code} ${problem.path}`),
    ["workflow.resources /resources/contextTokens", "workflow.resources /resources/toolCalls"],
  );
  assert.equal(short.ready, false);
});
