/**
 * Runs a workflow pack from whatever its last checkpoint already applied.
 *
 * A run verifies the reviewed lock and the parameters first, then hands the ordered steps to the
 * durable task runner, which owns the lease, the atomic checkpoint, and the receipt. Each step's
 * result is sealed beside the durable state before its checkpoint commits, so a process that stops
 * between the two writes resumes at the same step while every earlier result stays readable.
 *
 * The caller supplies the executor, the clock, and the idempotency key. Nothing here reads a system
 * clock, a random source, the network, or a path outside the run folder, so two equal runs produce
 * equal digests.
 */
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DurableTaskState } from "../contracts/durable.ts";
import type {
  TaskBudget,
  TaskCriterionEvidence,
  TaskProblem,
  WorkflowClaim,
  WorkflowClaimResult,
  WorkflowPackLock,
  WorkflowPackManifest,
  WorkflowPackStep,
  WorkflowParameterValue,
} from "../contracts/task.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { acceptanceOutcomes, type TaskCriterionResult } from "../tasks/acceptance.ts";
import { DurableStepError } from "../tasks/durable-retry.ts";
import { runDurableTask, type DurableStepDefinition } from "../tasks/durable-run.ts";
import { parseDurableTaskState, sealDurableState } from "../tasks/durable.ts";
import { taskIdOf } from "../tasks/identity.ts";
import { stepNeedsApproval, workflowPackDigest, workflowPolicyDigest } from "./workflow.ts";
import { verifyWorkflowPackLock } from "./workflow-lock.ts";
import { workflowPreflight } from "./workflow-params.ts";

/** Folder under a site root that holds workflow run records. */
export const WORKFLOW_RESULTS_DIR = ".mizzen/agent/workflow";

/** The only workflow run record version. */
export const WORKFLOW_RECORD_VERSION = 1;

/** The result of one step: one reference per declared output, plus the evidence it produced. */
export interface WorkflowStepResult {
  /** A reference or digest for each declared output of the step. */
  readonly outputs: Readonly<Record<string, string>>;
  /** Evidence references, such as `signature:parseWidget:changed`. */
  readonly evidence: readonly string[];
}

/** What one step sees: the run's safe context and only the parameters it declares. */
export interface WorkflowStepContext {
  /** The registered durable task id. */
  readonly taskId: string;
  /** The pinned build snapshot every step reads. */
  readonly snapshot: string;
  /** The stable key this step's effect may use for idempotency. */
  readonly idempotencyKey: string;
  /** The declared parameter values, trimmed. */
  readonly parameters: Readonly<Record<string, WorkflowParameterValue>>;
  /** The same values with every secret replaced by `[redacted]`, for prompts and reports. */
  readonly redacted: Readonly<Record<string, WorkflowParameterValue>>;
}

/** Runs one step; a throw stops the run before the step's checkpoint. */
export type WorkflowStepRunner = (
  step: WorkflowPackStep,
  context: WorkflowStepContext,
) => WorkflowStepResult | Promise<WorkflowStepResult>;

/** What one run needs. */
export interface WorkflowRunOptions {
  /** The site root whose `.mizzen/agent/workflow` folder holds the run records. */
  readonly root: string;
  /** The validated manifest. */
  readonly manifest: WorkflowPackManifest;
  /** The reviewed lock the manifest must match. */
  readonly lock: WorkflowPackLock;
  /** The parameter values a caller supplies; validated before the first step. */
  readonly parameters: unknown;
  /** The pinned 64-character build snapshot. */
  readonly snapshot: string;
  /** The resource allowance for the whole run; a missing dimension is not checked. */
  readonly resources?: Partial<TaskBudget>;
  /** The caller's idempotency key; the same key always addresses the same task. */
  readonly taskKey: string;
  /** The one agent allowed to advance the run. */
  readonly owner: string;
  /** The lease lifetime in milliseconds. */
  readonly leaseTtlMs: number;
  /** The caller's current time; called once per lease and step. */
  readonly nowMs: () => number;
  /** The executor for each pending step. */
  readonly execute: WorkflowStepRunner;
  /** An existing durable state to resume; absent starts a fresh run. */
  readonly state?: DurableTaskState;
  /** The human decision the `human` policy requires before a `publish.` step. */
  readonly approval?: "approved" | "rejected";
  /** The caller's result for each executable check the pack declares. */
  readonly checks?: Readonly<Record<string, "passed" | "failed" | "skipped">>;
  /** Release claims, each of which must link to an executable acceptance case. */
  readonly claims?: readonly WorkflowClaim[];
}

/** One declared output, with the producing steps' references and evidence. */
export interface WorkflowOutputResult {
  readonly id: string;
  /** Each producing step's output reference, in step order. */
  readonly refs: readonly string[];
  /** Every evidence reference the producing steps returned, in step order. */
  readonly evidence: readonly string[];
}

/** What one run produced. */
export interface WorkflowRunResult {
  /** The task id derived from the caller's key. */
  readonly taskId: string;
  /** True when every step applied and the durable task sealed its receipt. */
  readonly success: boolean;
  /** The state after the run, including its lease renewal. */
  readonly state?: DurableTaskState;
  /** Steps applied during this run, in order. */
  readonly applied: readonly string[];
  /** Steps already applied before this run, in order. */
  readonly skipped: readonly string[];
  /** The declared outputs, in manifest order. */
  readonly outputs: readonly WorkflowOutputResult[];
  /** Each acceptance criterion's outcome, in manifest order. */
  readonly acceptance: readonly TaskCriterionResult[];
  /** Each supplied claim and whether it links to an acceptance case, in caller order. */
  readonly claims: readonly WorkflowClaimResult[];
  /** SHA-256 over the pack, parameters, snapshot, policy, and step digests. */
  readonly resultsDigest?: string;
  /** The durable receipt digest, present exactly when the task finished. */
  readonly receipt?: string;
  /** Why the run stopped or cannot be trusted; empty on success. */
  readonly problems: readonly TaskProblem[];
}

/** One applied step as the run record keeps it. */
export interface WorkflowRecordedStep {
  /** The step id. */
  readonly id: string;
  /** SHA-256 over the step's outputs and evidence; equal to the durable step output. */
  readonly digest: string;
  /** The output references the step produced. */
  readonly outputs: Readonly<Record<string, string>>;
  /** The evidence references the step produced. */
  readonly evidence: readonly string[];
}

/** The sealed record of one run's applied step results. */
export interface WorkflowRunRecord {
  readonly version: 1;
  readonly taskId: string;
  /** SHA-256 of the manifest the run was planned with. */
  readonly manifest: string;
  /** The pinned build snapshot. */
  readonly snapshot: string;
  /** The pack's policy digest. */
  readonly policy: string;
  /** SHA-256 of the normalized parameter values; no value is stored. */
  readonly parameters: string;
  /** The applied steps, in order. */
  readonly steps: readonly WorkflowRecordedStep[];
}

/** The result of reading one run record. */
export interface WorkflowRecordResult {
  /** The record; present exactly when `problems` is empty. */
  readonly record?: WorkflowRunRecord;
  /** Why the record cannot be trusted; empty when it can. */
  readonly problems: readonly TaskProblem[];
}

/** The absolute path of a task's run record. */
export function workflowResultsPath(root: string, taskId: string): string {
  return join(root, WORKFLOW_RESULTS_DIR, `${taskId}.results.json`);
}

/** Runs a pack from its last checkpoint, applying only the steps that remain. */
export async function runWorkflowPack(options: WorkflowRunOptions): Promise<WorkflowRunResult> {
  const taskId = taskIdOf(options.taskKey);
  const packed = verifyWorkflowPackLock(options.manifest, options.lock);
  if (packed.length > 0) return failed(taskId, packed);

  const preflight = workflowPreflight(options.manifest, options.parameters, {
    snapshot: options.snapshot,
    ...(options.resources === undefined ? {} : { resources: options.resources }),
  });
  if (!preflight.ready) return failed(taskId, preflight.problems);
  const parameters = preflight.parameters ?? {};
  const redacted = preflight.redacted ?? {};

  const manifestDigest = workflowPackDigest(options.manifest);
  const policy = workflowPolicyDigest(options.manifest);
  const parametersDigest = sha256(canonicalJson(parameters));

  const starting =
    options.state === undefined
      ? freshState(taskId, options.snapshot, policy)
      : resumeState(options.state, taskId, options.snapshot, policy);
  if (starting.state === undefined) return failed(taskId, starting.problems);
  let state = starting.state;

  const header: WorkflowRunRecord = {
    version: 1,
    taskId,
    manifest: manifestDigest,
    snapshot: options.snapshot,
    policy,
    parameters: parametersDigest,
    steps: [],
  };
  const read = state.step === 0 ? { record: header, problems: [] } : await readWorkflowRecord(options.root, taskId);
  if (read.record === undefined) return failed(taskId, read.problems);
  const recordProblems = recordMatches(read.record, state, header);
  if (recordProblems.length > 0) return failed(taskId, recordProblems);
  const steps = [...read.record.steps];

  const plan: readonly DurableStepDefinition[] = options.manifest.steps.map((step) => ({
    id: step.id,
    run: async (current) => {
      if (stepNeedsApproval(step) && options.manifest.policy.approval === "human" && options.approval !== "approved") {
        throw new DurableStepError(
          "workflow-approval",
          `Step \`${step.id}\` publishes, and pack \`${options.manifest.id}\` needs an approved review before it runs.`,
        );
      }
      const result = await options.execute(step, stepContext(step, taskId, options.snapshot, parameters, redacted));
      const checked = checkedResult(step, result);
      if (typeof checked === "string") throw new DurableStepError("workflow-output", checked);
      const digest = stepDigest(checked);
      steps.splice(current.step, steps.length, { id: step.id, digest, outputs: checked.outputs, evidence: checked.evidence });
      await writeWorkflowRecord(options.root, { ...header, steps });
      return digest;
    },
  }));

  const ran = await runDurableTask({
    root: options.root,
    state,
    plan,
    owner: options.owner,
    leaseTtlMs: options.leaseTtlMs,
    nowMs: options.nowMs,
  });
  if (ran.state !== undefined) state = ran.state;
  if (ran.problems.length > 0) {
    return {
      ...failed(taskId, ran.problems),
      applied: ran.applied,
      skipped: ran.skipped,
      state,
      outputs: outputsOf(options.manifest, state, steps),
    };
  }

  const problems: TaskProblem[] = [];
  if (state.status !== "done" || state.receipt === null) {
    problems.push({
      path: "/status",
      code: "workflow.incomplete",
      message: `The run stopped at step ${state.step} of ${options.manifest.steps.length} with status \`${state.status}\`; it is not a finished workflow.`,
    });
    return { ...failed(taskId, problems), applied: ran.applied, skipped: ran.skipped, state };
  }

  const finalProblems = recordMatches(readRecordOf(steps, header), state, header);
  if (finalProblems.length > 0) return { ...failed(taskId, finalProblems), applied: ran.applied, skipped: ran.skipped, state };

  const outputs = outputsOf(options.manifest, state, steps);
  const acceptance = acceptanceOf(options.manifest, options);
  const claims = claimsOf(options.manifest, options.claims ?? []);
  const proof = [
    ...evidenceProblems(options.manifest, outputs),
    ...acceptanceProblems(options.manifest, acceptance),
    ...claimProblems(claims),
  ];

  return {
    taskId,
    success: proof.length === 0,
    state,
    applied: ran.applied,
    skipped: ran.skipped,
    outputs,
    acceptance,
    claims,
    resultsDigest: resultsDigestOf(header, state, steps),
    receipt: state.receipt.digest,
    problems: proof,
  };
}

/** Reads a run record, refusing a shape or digest that cannot be trusted. */
export async function readWorkflowRecord(root: string, taskId: string): Promise<WorkflowRecordResult> {
  let text: string;
  try {
    text = await readFile(workflowResultsPath(root, taskId), "utf8");
  } catch {
    return {
      problems: [
        {
          path: "",
          code: "workflow.record",
          message: `Task \`${taskId}\` has applied steps but its run record is missing; it cannot prove what those steps produced.`,
        },
      ],
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { problems: [{ path: "", code: "workflow.record", message: "The run record is not valid JSON." }] };
  }
  return checkRecord(value);
}

/** Writes a run record through one rename, so a reader never sees a partial file. */
export async function writeWorkflowRecord(root: string, record: WorkflowRunRecord): Promise<void> {
  const path = workflowResultsPath(root, record.taskId);
  await mkdir(dirname(path), { recursive: true });
  const staging = await mkdtemp(join(dirname(path), ".stage-"));
  try {
    await writeFile(join(staging, "record.json"), `${JSON.stringify(record, undefined, 2)}\n`, "utf8");
    await rename(join(staging, "record.json"), path);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** The digest of one step's result; the value the durable checkpoint records. */
export function stepDigest(result: WorkflowStepResult): string {
  return sha256(canonicalJson({ outputs: result.outputs, evidence: result.evidence }));
}

/** A fresh ready state pinned to the run's snapshot and policy. */
function freshState(taskId: string, snapshot: string, policy: string): { state?: DurableTaskState; problems: readonly TaskProblem[] } {
  return parseDurableTaskState(
    sealDurableState({
      version: 1,
      taskId,
      goal: "Run a workflow pack",
      step: 0,
      snapshot,
      policy,
      status: "ready",
      steps: [],
      checkpoint: null,
      receipt: null,
      lease: null,
      cancelRequested: false,
      cancelReason: null,
      effects: [],
    }),
  );
}

/** A resumed state, refused when it belongs to another task, snapshot, or policy. */
function resumeState(
  value: DurableTaskState,
  taskId: string,
  snapshot: string,
  policy: string,
): { state?: DurableTaskState; problems: readonly TaskProblem[] } {
  const parsed = parseDurableTaskState(value);
  if (parsed.state === undefined) return { problems: parsed.problems };
  const problems: TaskProblem[] = [];
  if (parsed.state.taskId !== taskId) {
    problems.push({
      path: "/taskId",
      code: "workflow.resume-task",
      message: `The state belongs to task \`${parsed.state.taskId}\`, not \`${taskId}\`; resume with the original key.`,
    });
  }
  if (parsed.state.snapshot !== snapshot) {
    problems.push({
      path: "/snapshot",
      code: "workflow.resume-snapshot",
      message: `The state is pinned to snapshot \`${parsed.state.snapshot}\`, not \`${snapshot}\`; resume against the original snapshot.`,
    });
  }
  if (parsed.state.policy !== policy) {
    problems.push({
      path: "/policy",
      code: "workflow.resume-policy",
      message: "The state's policy differs from this pack's policy; resume with the original manifest.",
    });
  }
  return problems.length === 0 ? { state: parsed.state, problems } : { problems };
}

/** The record a state can prove: its header and its applied step digests must agree. */
function recordMatches(
  record: WorkflowRunRecord,
  state: DurableTaskState,
  header: WorkflowRunRecord,
): readonly TaskProblem[] {
  const problems: TaskProblem[] = [];
  for (const field of ["manifest", "snapshot", "policy", "parameters"] as const) {
    if (record[field] !== header[field]) {
      problems.push({
        path: `/${field}`,
        code: "workflow.record-mismatch",
        message: `The run record's \`${field}\` differs from this run's; a changed pack or input needs a new run key.`,
      });
    }
  }
  state.steps.forEach((step, index) => {
    if (record.steps[index]?.id !== step.id) {
      problems.push({
        path: `/steps/${index}/id`,
        code: "workflow.record-mismatch",
        message: `The checkpoint applied \`${step.id}\` at position ${index}, but the run record has \`${record.steps[index]?.id ?? "nothing"}\`.`,
      });
    } else if (record.steps[index]?.digest !== step.output) {
      problems.push({
        path: `/steps/${index}/digest`,
        code: "workflow.record-mismatch",
        message: `The run record's digest for step \`${step.id}\` differs from its checkpoint; the record was changed after the checkpoint.`,
      });
    }
  });
  return problems;
}

/** The header a record is compared against, from the in-memory steps of this run. */
function readRecordOf(steps: readonly WorkflowRecordedStep[], header: WorkflowRunRecord): WorkflowRunRecord {
  return { ...header, steps };
}

/** One step's result, refused unless it names exactly its declared outputs with non-empty references. */
function checkedResult(step: WorkflowPackStep, result: WorkflowStepResult): WorkflowStepResult | string {
  const keys = Object.keys(result.outputs).sort();
  const declared = [...step.outputs].sort();
  if (keys.length !== declared.length || keys.some((key, index) => key !== declared[index])) {
    return `Step \`${step.id}\` must produce exactly ${declared.map((id) => `\`${id}\``).join(", ")}; it produced ${keys.map((id) => `\`${id}\``).join(", ") || "nothing"}.`;
  }
  for (const id of declared) {
    const ref = result.outputs[id];
    if (typeof ref !== "string" || ref.trim() === "") {
      return `Step \`${step.id}\` produced \`${id}\` with an empty reference; give the output a stable reference or digest.`;
    }
  }
  if (!result.evidence.every((item) => typeof item === "string" && item.trim() !== "")) {
    return `Step \`${step.id}\` returned empty evidence; every evidence reference must be a non-empty string.`;
  }
  return result;
}

/** The declared outputs with their producers' references and evidence, in manifest order. */
function outputsOf(
  manifest: WorkflowPackManifest,
  state: DurableTaskState,
  steps: readonly WorkflowRecordedStep[],
): readonly WorkflowOutputResult[] {
  return manifest.outputs.map((output) => {
    const refs: string[] = [];
    const evidence: string[] = [];
    manifest.steps.forEach((step, index) => {
      if (state.steps[index] === undefined || !step.outputs.includes(output.id)) return;
      const recorded = steps[index];
      const ref = recorded?.outputs[output.id];
      if (ref !== undefined) refs.push(ref);
      if (recorded !== undefined) evidence.push(...recorded.evidence);
    });
    return { id: output.id, refs, evidence };
  });
}

/** SHA-256 over the pack, parameters, snapshot, policy, and applied step digests. */
function resultsDigestOf(
  header: WorkflowRunRecord,
  state: DurableTaskState,
  steps: readonly WorkflowRecordedStep[],
): string {
  return sha256(
    canonicalJson({
      taskId: state.taskId,
      manifest: header.manifest,
      snapshot: header.snapshot,
      policy: header.policy,
      parameters: header.parameters,
      steps: state.steps.map((step, index) => ({ id: step.id, digest: steps[index]?.digest ?? step.output })),
    }),
  );
}

/** The parameters a step may read: only the inputs it declares. */
function stepContext(
  step: WorkflowPackStep,
  taskId: string,
  snapshot: string,
  parameters: Readonly<Record<string, WorkflowParameterValue>>,
  redacted: Readonly<Record<string, WorkflowParameterValue>>,
): WorkflowStepContext {
  const mine = (values: Readonly<Record<string, WorkflowParameterValue>>): Record<string, WorkflowParameterValue> =>
    Object.fromEntries(step.inputs.filter((name) => values[name] !== undefined).map((name) => [name, values[name]!]));
  return {
    taskId,
    snapshot,
    idempotencyKey: sha256(`mizzen-workflow-step\0${taskId}\0${step.id}`),
    parameters: mine(parameters),
    redacted: mine(redacted),
  };
}

/** A failed result with every other field empty. */
function failed(taskId: string, problems: readonly TaskProblem[]): WorkflowRunResult {
  return { taskId, success: false, applied: [], skipped: [], outputs: [], acceptance: [], claims: [], problems };
}

/** Each claim, linked when its check is named by an acceptance criterion. */
function claimsOf(manifest: WorkflowPackManifest, claims: readonly WorkflowClaim[]): readonly WorkflowClaimResult[] {
  const acceptanceChecks = new Set(
    manifest.acceptance.flatMap((criterion) => (criterion.check === undefined ? [] : [criterion.check])),
  );
  return claims.map((claim) => ({ id: claim.id, check: claim.check, linked: acceptanceChecks.has(claim.check) }));
}

/** A problem for every claim that links to no executable acceptance case. */
function claimProblems(claims: readonly WorkflowClaimResult[]): readonly TaskProblem[] {
  return claims.flatMap((claim, index) =>
    claim.linked
      ? []
      : [
          {
            path: `/claims/${index}/check`,
            code: "workflow.claim-unlinked",
            message: `Claim \`${claim.id}\` names check \`${claim.check}\`, which no acceptance criterion uses; link it to an executable acceptance case.`,
          },
        ],
  );
}

/** Every declared output's evidence kinds, checked against what its producing steps returned. */
function evidenceProblems(
  manifest: WorkflowPackManifest,
  outputs: readonly WorkflowOutputResult[],
): readonly TaskProblem[] {
  const problems: TaskProblem[] = [];
  manifest.outputs.forEach((output, index) => {
    const produced = outputs[index]?.evidence ?? [];
    const kinds = new Set(produced.map(evidenceKind));
    for (const required of output.evidence) {
      if (!kinds.has(required)) {
        problems.push({
          path: `/outputs/${index}/evidence`,
          code: "workflow.evidence-missing",
          message: `Output \`${output.id}\` needs \`${required}\` evidence, but its steps returned ${produced.length === 0 ? "none" : produced.map((ref) => `\`${ref}\``).join(", ")}; completing the steps is not proof.`,
        });
      }
    }
  });
  return problems;
}

/** The evidence kind of a reference, the text before its first colon. */
function evidenceKind(ref: string): string {
  const colon = ref.indexOf(":");
  return colon === -1 ? ref : ref.slice(0, colon);
}

/** Each acceptance criterion's outcome against the caller's checks and review decision. */
function acceptanceOf(
  manifest: WorkflowPackManifest,
  options: WorkflowRunOptions,
): readonly TaskCriterionResult[] {
  const evidence = new Map<string, TaskCriterionEvidence>();
  for (const criterion of manifest.acceptance) {
    if (criterion.check !== undefined) {
      evidence.set(criterion.id, {
        check: { id: criterion.check, status: options.checks?.[criterion.check] ?? "skipped" },
      });
    } else if (criterion.review === true) {
      evidence.set(
        criterion.id,
        options.approval === "approved"
          ? { review: { status: "approved" } }
          : options.approval === "rejected"
            ? { review: { status: "rejected" } }
            : {},
      );
    }
  }
  return acceptanceOutcomes(manifest.acceptance, evidence);
}

/** A problem for every criterion that is not proved, so an unproved pack is never a success. */
function acceptanceProblems(
  manifest: WorkflowPackManifest,
  outcomes: readonly TaskCriterionResult[],
): readonly TaskProblem[] {
  return manifest.acceptance.flatMap((criterion, index) => {
    const outcome = outcomes[index]?.outcome;
    if (outcome === "proved") return [];
    const why =
      outcome === "failed"
        ? "failed"
        : outcome === "needs-review"
          ? "still needs human review"
          : "is still pending a passing check";
    return [
      {
        path: `/acceptance/${index}`,
        code: "workflow.acceptance",
        message: `Criterion \`${criterion.id}\` ${why}; the run is not a finished workflow until it is proved.`,
      },
    ];
  });
}

/** Validates an already-decoded record value. */
function checkRecord(value: unknown): WorkflowRecordResult {
  const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
  const problems: TaskProblem[] = [];
  if (record === undefined) {
    return { problems: [{ path: "", code: "workflow.record", message: "The run record must be a JSON object." }] };
  }
  if (record.version !== WORKFLOW_RECORD_VERSION) {
    problems.push({ path: "/version", code: "workflow.record", message: "Only workflow run record version 1 is supported." });
  }
  for (const field of ["taskId", "manifest", "snapshot", "policy", "parameters"] as const) {
    if (typeof record[field] !== "string" || record[field] === "") {
      problems.push({ path: `/${field}`, code: "workflow.record", message: `The run record's \`${field}\` must be a non-empty string.` });
    }
  }
  const steps = record.steps;
  if (!Array.isArray(steps)) {
    problems.push({ path: "/steps", code: "workflow.record", message: "The run record's `steps` must be an array." });
  } else {
    steps.forEach((step, index) => {
      const entry = typeof step === "object" && step !== null ? (step as Record<string, unknown>) : undefined;
      if (entry === undefined || typeof entry.id !== "string" || typeof entry.digest !== "string") {
        problems.push({ path: `/steps/${index}`, code: "workflow.record", message: `Step record ${index} needs an \`id\` and a \`digest\`.` });
      }
    });
  }
  return problems.length === 0 ? { record: value as WorkflowRunRecord, problems } : { problems };
}
