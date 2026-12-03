/**
 * Validates a run's parameters and resources before the first step, and keeps a secret out of every
 * prompt and report.
 *
 * Parameters are checked against the manifest's own input declarations: every required value is
 * present, no undeclared value is accepted, and each value has the declared kind, path shape, and
 * enum membership. A diagnostic names the field and the expected kind, never the supplied value, so
 * an invalid secret is not echoed. The parser returns two maps: the real values for the executor and
 * a redacted map, where every secret is `[redacted]`, for prompts and reports.
 *
 * Preflight also refuses an unpinned snapshot and a run whose resource allowance is below the sum
 * of the step budgets. Nothing here reads a clock, a file, or the network.
 */
import type {
  TaskBudget,
  TaskProblem,
  WorkflowPackInput,
  WorkflowPackManifest,
  WorkflowParameterValue,
} from "../contracts/task.ts";
import { workflowValueMatches } from "./workflow.ts";

/** The value shown wherever a secret would otherwise appear. */
export const REDACTED_VALUE = "[redacted]";

/** The parsed parameters: real values for the executor, redacted values for prompts and reports. */
export interface WorkflowParametersResult {
  /** The normalized values, with defaults filled; present exactly when `problems` is empty. */
  readonly parameters?: Readonly<Record<string, WorkflowParameterValue>>;
  /** The same values with every secret replaced by {@link REDACTED_VALUE}. */
  readonly redacted?: Readonly<Record<string, WorkflowParameterValue>>;
  /** Every parameter problem, in manifest order; empty when the values are valid. */
  readonly problems: readonly TaskProblem[];
}

/** What a run must supply besides its parameters. */
export interface WorkflowPreflightOptions {
  /** The pinned build snapshot the run reads; a 64-character lowercase SHA-256 digest. */
  readonly snapshot?: string;
  /** The resource allowance for the whole run; a missing dimension is not checked. */
  readonly resources?: Partial<TaskBudget>;
}

/** The preflight result: the parameters and every reason the run may not start. */
export interface WorkflowPreflightResult extends WorkflowParametersResult {
  /** True when the parameters, snapshot, and resources all passed. */
  readonly ready: boolean;
}

/** Parses a caller's parameter values against the manifest's input declarations. */
export function parseWorkflowParameters(
  manifest: WorkflowPackManifest,
  values: unknown,
): WorkflowParametersResult {
  const supplied = recordOf(values);
  if (supplied === undefined) {
    return {
      problems: [
        {
          path: "/values",
          code: "workflow.parameters-shape",
          message: "A run's `values` must be a JSON object from parameter name to value.",
        },
      ],
    };
  }

  const problems: TaskProblem[] = [];
  const declared = new Set(manifest.inputs.map((input) => input.name));
  for (const name of Object.keys(supplied).sort(byCodePoint)) {
    if (!declared.has(name)) {
      problems.push({
        path: `/values/${name}`,
        code: "workflow.parameter-unknown",
        message: `\`${name}\` is not an input of pack \`${manifest.id}\`; remove it or declare it.`,
      });
    }
  }

  const parameters: Record<string, WorkflowParameterValue> = {};
  const redacted: Record<string, WorkflowParameterValue> = {};
  manifest.inputs.forEach((input) => {
    const value = Object.prototype.hasOwnProperty.call(supplied, input.name) ? supplied[input.name] : undefined;
    const chosen = value === undefined ? input.default : value;
    if (chosen === undefined) {
      if (input.required === true) {
        problems.push({
          path: `/values/${input.name}`,
          code: "workflow.parameter-missing",
          message: `Input \`${input.name}\` is required; supply it as \`/values/${input.name}\`.`,
        });
      }
      return;
    }
    const problem = valueProblem(input, chosen, `/values/${input.name}`);
    if (problem !== undefined) {
      problems.push(problem);
      return;
    }
    const normalized = normalizedValue(chosen as WorkflowParameterValue);
    parameters[input.name] = normalized;
    redacted[input.name] = input.secret === true ? REDACTED_VALUE : normalized;
  });

  return problems.length === 0 ? { parameters, redacted, problems } : { problems };
}

/** Parses parameters, then checks the pinned snapshot and the resource allowance. */
export function workflowPreflight(
  manifest: WorkflowPackManifest,
  values: unknown,
  options: WorkflowPreflightOptions = {},
): WorkflowPreflightResult {
  const parsed = parseWorkflowParameters(manifest, values);
  const problems: TaskProblem[] = [...parsed.problems];

  if (options.snapshot === undefined || !/^[0-9a-f]{64}$/.test(options.snapshot)) {
    problems.push({
      path: "/snapshot",
      code: "workflow.snapshot",
      message: "A run needs a pinned 64-character lowercase SHA-256 build snapshot.",
    });
  }

  const required = totalBudget(manifest);
  const resources = options.resources ?? {};
  for (const dimension of ["contextTokens", "toolCalls", "timeMs"] as const) {
    const allowed = resources[dimension];
    if (allowed !== undefined && allowed < required[dimension]) {
      problems.push({
        path: `/resources/${dimension}`,
        code: "workflow.resources",
        message: `The pack's steps need ${required[dimension]} ${dimension}, but the run allows ${allowed}.`,
      });
    }
  }

  return problems.length === 0
    ? { ...parsed, ready: true }
    : { ...(parsed.parameters === undefined ? {} : { parameters: parsed.parameters, redacted: parsed.redacted }), ready: false, problems };
}

/** The sum of every step's budget; the least a run must allow. */
export function totalBudget(manifest: WorkflowPackManifest): TaskBudget {
  let contextTokens = 0;
  let toolCalls = 0;
  let timeMs = 0;
  for (const step of manifest.steps) {
    contextTokens += step.budget.contextTokens;
    toolCalls += step.budget.toolCalls;
    timeMs += step.budget.timeMs;
  }
  return { contextTokens, toolCalls, timeMs };
}

/** The problem one value has, or `undefined`; the value itself is never in the message. */
function valueProblem(
  input: WorkflowPackInput,
  value: unknown,
  path: string,
): TaskProblem | undefined {
  if (!workflowValueMatches(input, value)) {
    return {
      path,
      code: "workflow.parameter-type",
      message:
        input.type === "path"
          ? `Input \`${input.name}\` must be a relative path with forward slashes that stays inside its folder.`
          : `Input \`${input.name}\` must be ${typeSentence(input.type)}; found ${typeof value}.`,
    };
  }
  if (typeof value === "string" && input.enum !== undefined && !input.enum.includes(value)) {
    return {
      path,
      code: "workflow.parameter-enum",
      message: `Input \`${input.name}\` must be one of: ${input.enum.map((allowed) => `\`${allowed}\``).join(", ")}.`,
    };
  }
  if (Array.isArray(value) && input.enum !== undefined && value.some((item) => !input.enum!.includes(item))) {
    return {
      path,
      code: "workflow.parameter-enum",
      message: `Every value of input \`${input.name}\` must be one of: ${input.enum.map((allowed) => `\`${allowed}\``).join(", ")}.`,
    };
  }
  return undefined;
}

/** The expected kind as a sentence fragment. */
function typeSentence(type: WorkflowPackInput["type"]): string {
  return type === "string[]" ? "an array of strings" : type === "path" ? "a relative path" : `a ${type}`;
}

/** A JSON object, or `undefined` for arrays, null, and other values. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** One value with its strings trimmed. */
function normalizedValue(value: WorkflowParameterValue): WorkflowParameterValue {
  return Array.isArray(value)
    ? value.map((item) => item.trim())
    : typeof value === "string"
      ? value.trim()
      : value;
}

/** Code-point ordering, so a sort never depends on the host locale. */
function byCodePoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
