// acc-029-workflow-packs-1: a versioned pack manifest names identity, version, inputs, steps, capabilities, policy, and outputs, and an incomplete or incompatible pack is refused before any step runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import {
  parseWorkflowPackManifest,
  WORKFLOW_PACK_VERSION,
  workflowDeclaredChecks,
  workflowPackDigest,
} from "../../src/packs/workflow.ts";

const schema = JSON.parse(
  readFileSync(new URL("../../schema/workflow-pack.schema.json", import.meta.url), "utf8"),
) as object;
const fixture = JSON.parse(
  readFileSync(new URL("../fixtures/workflow-packs/manifest.json", import.meta.url), "utf8"),
) as Record<string, any>;

// ajv is CommonJS: its default export is the class at run time, but its types name it.
const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

/** A mutable copy of the fixture. */
function clone(): Record<string, any> {
  return structuredClone(fixture) as Record<string, any>;
}

/** The problem paths and codes a value produces. */
function problems(value: unknown): { path: string; code: string }[] {
  const parsed = parseWorkflowPackManifest(value);
  assert.equal(parsed.manifest, undefined);
  return parsed.problems.map((problem) => ({ path: problem.path, code: problem.code }));
}

test("the first workflow pack fixture matches the public schema and the parser", () => {
  assert.equal(validate(fixture), true, JSON.stringify(validate.errors));
  const parsed = parseWorkflowPackManifest(fixture);
  assert.deepEqual(parsed.problems, []);
  assert.ok(parsed.manifest);
  assert.equal(WORKFLOW_PACK_VERSION, 1);
  assert.equal(parsed.manifest.id, "install-guide");
  assert.equal(parsed.manifest.packVersion, "1.0.0");
  assert.deepEqual(
    parsed.manifest.steps.map((step) => [step.id, step.uses, step.checkpoint]),
    [
      ["read", "docs.read", true],
      ["propose", "docs.propose", true],
    ],
  );
  assert.deepEqual(workflowDeclaredChecks(parsed.manifest), ["docs-build", "outline"]);
  const again = parseWorkflowPackManifest(structuredClone(fixture)).manifest;
  assert.ok(again);
  assert.equal(workflowPackDigest(parsed.manifest), workflowPackDigest(again));
  assert.match(workflowPackDigest(parsed.manifest), /^[0-9a-f]{64}$/);
});

test("an incomplete pack is refused with the missing field's location", () => {
  const noSteps = clone();
  delete noSteps.steps;
  assert.deepEqual(problems(noSteps), [{ path: "/steps", code: "workflow.schema" }]);

  const noOutputs = clone();
  noOutputs.steps[0].outputs = [];
  assert.deepEqual(problems(noOutputs), [{ path: "/steps/0/outputs", code: "workflow.schema" }]);
});

test("an unknown field or an incompatible version is refused", () => {
  const unknown = clone();
  unknown.steps[0].timeout = 10;
  assert.deepEqual(problems(unknown), [{ path: "/steps/0/timeout", code: "workflow.schema" }]);

  const version = clone();
  version.version = 2;
  assert.deepEqual(problems(version), [{ path: "/version", code: "workflow.schema" }]);
});

test("an undeclared step input, output, or unproduced output is refused", () => {
  const input = clone();
  input.steps[0].inputs = ["missing"];
  assert.deepEqual(problems(input), [{ path: "/steps/0/inputs", code: "workflow.step-input" }]);

  const output = clone();
  output.steps[0].outputs = ["missing"];
  assert.ok(
    problems(output).some(
      (problem) => problem.path === "/steps/0/outputs" && problem.code === "workflow.step-output",
    ),
  );

  const unproduced = clone();
  unproduced.outputs.push({ id: "orphan", evidence: ["x"], checks: [] });
  assert.deepEqual(problems(unproduced), [{ path: "/outputs/2", code: "workflow.output-unproduced" }]);
});

test("a criterion must name a declared check or require review", () => {
  const undeclared = clone();
  undeclared.acceptance[0].check = "missing";
  assert.deepEqual(problems(undeclared), [
    { path: "/acceptance/0/check", code: "workflow.acceptance-check" },
  ]);

  const both = clone();
  both.acceptance[0].review = true;
  assert.deepEqual(problems(both), [{ path: "/acceptance/0", code: "workflow.criterion-shape" }]);
});

test("an input default must match its type and enum", () => {
  const outside = clone();
  outside.inputs[1].default = "beta";
  assert.deepEqual(problems(outside), [{ path: "/inputs/1/default", code: "workflow.input-enum" }]);

  const number = clone();
  number.inputs[1].default = 3;
  assert.deepEqual(problems(number), [{ path: "/inputs/1/default", code: "workflow.input-default" }]);
});
