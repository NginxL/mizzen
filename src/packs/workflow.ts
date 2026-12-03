/**
 * The deterministic half of a workflow pack: parse untrusted JSON into {@link WorkflowPackManifest},
 * or explain every way it is malformed.
 *
 * The shape is checked against `../../schema/workflow-pack.schema.json` with ajv; ajv's findings
 * become a JSON Pointer and a sentence that says what to write instead. Once the shape is valid the
 * cross-field rules run: identities are unique, a step may name only declared inputs and outputs,
 * every declared output is produced by a step, an input default matches its type and enum, and an
 * acceptance criterion names a check a declared output carries or explicitly requires review.
 *
 * Parsing is local and synchronous: no network, no model, no clock, no file read. The digest a lock
 * pins is computed from the normalized manifest, so two runs on the same input give the same bytes.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { ErrorObject } from "ajv";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import { canonicalJson, sha256 } from "../data/lock.ts";
import type {
  TaskAcceptanceCriterion,
  TaskProblem,
  WorkflowPackInput,
  WorkflowPackManifest,
  WorkflowPackParseResult,
  WorkflowPackStep,
  WorkflowParameterValue,
} from "../contracts/task.ts";

/** The only workflow pack manifest version this parser accepts. */
export const WORKFLOW_PACK_VERSION = 1;

// ajv is CommonJS: its default export is the class at run time, but its types name it.
const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const schema = JSON.parse(
  readFileSync(new URL("../../schema/workflow-pack.schema.json", import.meta.url), "utf8"),
) as object;
const validateShape = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

/** Parses an already-decoded JSON value such as `JSON.parse(text)` into a manifest. */
export function parseWorkflowPackManifest(value: unknown): WorkflowPackParseResult {
  if (!validateShape(value)) {
    return { problems: schemaProblems(validateShape.errors ?? []) };
  }
  const manifest = normalize(value as WorkflowPackManifest);
  const problems = checkManifest(manifest);
  return problems.length === 0 ? { manifest, problems } : { problems };
}

/** SHA-256 of a normalized manifest; the value a reviewed lock pins. */
export function workflowPackDigest(manifest: WorkflowPackManifest): string {
  return sha256(`mizzen-workflow-pack\0${canonicalJson(normalize(manifest))}`);
}

/** SHA-256 of the pack's identity, policy, capabilities, and acceptance; the durable state's policy. */
export function workflowPolicyDigest(manifest: WorkflowPackManifest): string {
  return sha256(
    `mizzen-workflow-policy\0${canonicalJson({
      id: manifest.id,
      packVersion: manifest.packVersion,
      policy: manifest.policy,
      capabilities: manifest.capabilities,
      acceptance: manifest.acceptance,
    })}`,
  );
}

/** Every check the manifest declares, in a stable order. */
export function workflowDeclaredChecks(manifest: WorkflowPackManifest): readonly string[] {
  const checks = new Set<string>();
  for (const output of manifest.outputs) for (const check of output.checks) checks.add(check);
  return [...checks].sort(byCodePoint);
}

/** True when a value has the kind and enum an input declares. */
export function workflowValueMatches(input: WorkflowPackInput, value: unknown): boolean {
  switch (input.type) {
    case "string":
      return typeof value === "string";
    case "path":
      return typeof value === "string" && isRelativePath(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "string[]":
      return Array.isArray(value) && value.every((item) => typeof item === "string");
  }
}

/** A relative path with forward slashes that cannot leave its folder. */
export function isRelativePath(value: string): boolean {
  if (value.trim() === "" || value.startsWith("/") || value.includes("\\")) return false;
  if (/^[a-zA-Z]:/.test(value)) return false;
  return value.split("/").every((part) => part !== "..");
}

/** Trims every string the manifest holds, so the digest is stable across whitespace. */
function normalize(manifest: WorkflowPackManifest): WorkflowPackManifest {
  return {
    version: 1,
    id: manifest.id.trim(),
    title: manifest.title.trim(),
    packVersion: manifest.packVersion.trim(),
    ...(manifest.description === undefined ? {} : { description: manifest.description.trim() }),
    inputs: manifest.inputs.map((input) => ({
      name: input.name.trim(),
      type: input.type,
      ...(input.description === undefined ? {} : { description: input.description.trim() }),
      ...(input.required === undefined ? {} : { required: input.required }),
      ...(input.default === undefined ? {} : { default: normalizeValue(input.default) }),
      ...(input.enum === undefined ? {} : { enum: input.enum.map((value) => value.trim()) }),
      ...(input.secret === undefined ? {} : { secret: input.secret }),
    })),
    capabilities: manifest.capabilities.map((capability) => capability.trim()),
    policy: { approval: manifest.policy.approval },
    steps: manifest.steps.map((step) => ({
      id: step.id.trim(),
      uses: step.uses.trim(),
      inputs: step.inputs.map((name) => name.trim()),
      outputs: step.outputs.map((id) => id.trim()),
      budget: step.budget,
      checkpoint: true,
    })),
    outputs: manifest.outputs.map((output) => ({
      id: output.id.trim(),
      ...(output.description === undefined ? {} : { description: output.description.trim() }),
      evidence: output.evidence.map((item) => item.trim()),
      checks: output.checks.map((check) => check.trim()),
    })),
    acceptance: manifest.acceptance.map((criterion) => normalizeCriterion(criterion)),
    ...(manifest.sources === undefined
      ? {}
      : {
          sources: manifest.sources.map((source) => ({
            ref: source.ref.trim(),
            digest: source.digest.trim(),
          })),
        }),
  };
}

/** One parameter value, with its strings trimmed. */
function normalizeValue(value: WorkflowParameterValue): WorkflowParameterValue {
  return Array.isArray(value) ? value.map((item) => item.trim()) : typeof value === "string" ? value.trim() : value;
}

/** One criterion, trimmed; `review: true` is kept and `check` is trimmed when present. */
function normalizeCriterion(criterion: TaskAcceptanceCriterion): TaskAcceptanceCriterion {
  return {
    id: criterion.id.trim(),
    statement: criterion.statement.trim(),
    ...(criterion.check === undefined ? {} : { check: criterion.check.trim() }),
    ...(criterion.review === undefined ? {} : { review: true }),
    ...(criterion.knowledge === undefined ? {} : { knowledge: criterion.knowledge }),
    ...(criterion.needs === undefined ? {} : { needs: criterion.needs }),
  };
}

/** Every cross-field rule the shape alone cannot state. */
function checkManifest(manifest: WorkflowPackManifest): readonly TaskProblem[] {
  const problems: TaskProblem[] = [];
  const inputNames = new Set<string>();
  const outputIds = new Set<string>();
  const declaredChecks = new Set(workflowDeclaredChecks(manifest));
  const produced = new Set<string>();
  const declaredOutputIds = new Set(manifest.outputs.map((output) => output.id));

  manifest.inputs.forEach((input, index) => {
    if (inputNames.has(input.name)) {
      problems.push({
        path: `/inputs/${index}/name`,
        code: "workflow.duplicate",
        message: `Input \`${input.name}\` is declared more than once; give each parameter one name.`,
      });
    }
    inputNames.add(input.name);
    problems.push(...inputProblems(input, index));
  });

  manifest.steps.forEach((step, index) => {
    for (const name of step.inputs) {
      if (!inputNames.has(name)) {
        problems.push({
          path: `/steps/${index}/inputs`,
          code: "workflow.step-input",
          message: `Step \`${step.id}\` reads \`${name}\`, which no input declares; add the input or remove it from the step.`,
        });
      }
    }
    for (const id of step.outputs) {
      if (!declaredOutputIds.has(id)) {
        problems.push({
          path: `/steps/${index}/outputs`,
          code: "workflow.step-output",
          message: `Step \`${step.id}\` produces \`${id}\`, which no output declares; add the output or remove it from the step.`,
        });
      }
      produced.add(id);
    }
  });

  const stepIds = new Set<string>();
  manifest.steps.forEach((step, index) => {
    if (stepIds.has(step.id)) {
      problems.push({
        path: `/steps/${index}/id`,
        code: "workflow.duplicate",
        message: `Step \`${step.id}\` is declared more than once; a step applies once.`,
      });
    }
    stepIds.add(step.id);
  });

  manifest.outputs.forEach((output, index) => {
    if (outputIds.has(output.id)) {
      problems.push({
        path: `/outputs/${index}/id`,
        code: "workflow.duplicate",
        message: `Output \`${output.id}\` is declared more than once; give each output one id.`,
      });
    }
    outputIds.add(output.id);
    if (!produced.has(output.id)) {
      problems.push({
        path: `/outputs/${index}`,
        code: "workflow.output-unproduced",
        message: `Output \`${output.id}\` is declared but no step produces it; name it in a step's outputs.`,
      });
    }
  });

  const criterionIds = new Set<string>();
  manifest.acceptance.forEach((criterion, index) => {
    if (criterionIds.has(criterion.id)) {
      problems.push({
        path: `/acceptance/${index}/id`,
        code: "workflow.duplicate",
        message: `Criterion \`${criterion.id}\` is declared more than once.`,
      });
    }
    criterionIds.add(criterion.id);
    if (criterion.check !== undefined && !declaredChecks.has(criterion.check)) {
      problems.push({
        path: `/acceptance/${index}/check`,
        code: "workflow.acceptance-check",
        message: `Criterion \`${criterion.id}\` names check \`${criterion.check}\`, which no output declares; declare the check on an output or use \`review: true\`.`,
      });
    }
  });

  const refs = new Set<string>();
  (manifest.sources ?? []).forEach((source, index) => {
    if (refs.has(source.ref)) {
      problems.push({
        path: `/sources/${index}/ref`,
        code: "workflow.duplicate",
        message: `Source \`${source.ref}\` is pinned more than once.`,
      });
    }
    refs.add(source.ref);
  });

  return problems;
}

/** The rules a single input's type, default, and enum must satisfy. */
function inputProblems(input: WorkflowPackInput, index: number): readonly TaskProblem[] {
  const problems: TaskProblem[] = [];
  const at = (field: string): string => `/inputs/${index}/${field}`;

  if (input.required === true && input.default !== undefined) {
    problems.push({
      path: at("default"),
      code: "workflow.input-default",
      message: `Input \`${input.name}\` is required and also has a default; keep the default only on an optional input.`,
    });
  }
  if (input.default !== undefined && !workflowValueMatches(input, input.default)) {
    problems.push({
      path: at("default"),
      code: "workflow.input-default",
      message: `Input \`${input.name}\` has a default that is not ${input.type}; write a value of the declared type.`,
    });
  }
  if (input.enum !== undefined) {
    if (input.type !== "string" && input.type !== "path") {
      problems.push({
        path: at("enum"),
        code: "workflow.input-enum",
        message: `Input \`${input.name}\` declares a string enum on a ${input.type} input; use \`string\` or \`path\`.`,
      });
    }
    if (typeof input.default === "string" && !input.enum.includes(input.default)) {
      problems.push({
        path: at("default"),
        code: "workflow.input-enum",
        message: `Input \`${input.name}\` has a default outside its enum; add the value or change the default.`,
      });
    }
  }
  return problems;
}

/** Translates ajv findings into stable codes, pointers, and sentences. */
function schemaProblems(errors: readonly ErrorObject[]): readonly TaskProblem[] {
  const branchPaths = new Set(
    errors.filter((error) => error.keyword === "oneOf").map((error) => error.instancePath),
  );
  return errors
    .filter(
      (error) =>
        error.keyword === "oneOf" ||
        ![...branchPaths].some((path) =>
          error.instancePath === path ? true : error.instancePath.startsWith(`${path}/`),
        ),
    )
    .map((error) => {
      if (error.keyword === "oneOf") {
        return {
          path: error.instancePath,
          code: "workflow.criterion-shape",
          message: `A criterion at \`${error.instancePath}\` needs exactly one of \`check\` (a declared check) or \`review: true\` (explicit human review).`,
        };
      }
      const missing =
        error.keyword === "required"
          ? `/${String((error.params as { missingProperty?: string }).missingProperty ?? "")}`
          : error.keyword === "additionalProperties"
            ? `/${String((error.params as { additionalProperty?: string }).additionalProperty ?? "")}`
            : "";
      const path = `${error.instancePath}${missing}`;
      return {
        path,
        code: "workflow.schema",
        message: `The workflow pack at \`${path === "" ? "/" : path}\` ${error.message ?? "is invalid"}.`,
      };
    });
}

/** Code-point ordering, so a sort never depends on the host locale. */
function byCodePoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** True when a step's tool name needs approval before it runs. */
export function stepNeedsApproval(step: WorkflowPackStep): boolean {
  return step.uses.startsWith("publish.");
}
