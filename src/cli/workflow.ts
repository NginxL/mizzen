/**
 * `mizzen workflow list|verify|run`: discover installed and local packs, verify one against its
 * reviewed lock, or run one with step results a caller supplies.
 *
 * `list` reads only local folders and the shipped pack list; it never contacts a registry.
 * `verify` parses a manifest and, with `--lock`, compares it with the reviewed lock. `run` executes
 * the checkpointed steps through the caller's step results file, so the command performs no
 * undeclared tool work: the host supplies each step's outputs and evidence.
 *
 * Exit codes are the CLI's: 0 ok, 1 a refused pack or run, 2 usage. Diagnostics go to stderr in one
 * pass, and `--json` prints the machine result.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { WorkflowClaim, WorkflowPackLock } from "../contracts/task.ts";
import { discoverWorkflowPacks, WORKFLOW_PACK_DIR } from "../packs/workflow-discovery.ts";
import { parseWorkflowPackLock, verifyWorkflowPackLock } from "../packs/workflow-lock.ts";
import { runWorkflowPack, type WorkflowStepResult } from "../packs/workflow-run.ts";
import { parseWorkflowPackManifest } from "../packs/workflow.ts";

/** What the command may write. */
export interface WorkflowIo {
  /** Writes a result or a listing to stdout. */
  readonly write: (text: string) => void;
  /** Writes diagnostics to stderr. */
  readonly error: (message: string) => void;
}

/** Parses `workflow` arguments and runs the subcommand. */
export async function runWorkflow(args: readonly string[], io: WorkflowIo): Promise<number> {
  if (args.includes("-h") || args.includes("--help")) {
    io.write(usage);
    return 0;
  }
  const [subcommand, ...rest] = args;
  if (subcommand === undefined) {
    io.write(usage);
    return 0;
  }
  switch (subcommand) {
    case "list":
      return list(rest, io);
    case "verify":
      return verify(rest, io);
    case "run":
      return run(rest, io);
    default:
      io.error(`mizzen workflow: unknown subcommand \`${subcommand}\`; use list, verify, or run`);
      return 2;
  }
}

/** The command's help. */
export const usage = `Usage: mizzen workflow <subcommand> [options]

Subcommands:
  list [dir]                       List shipped and local packs (--dir <path> repeats, --json)
  verify <manifest.json>           Validate a manifest (--lock <file>, --json)
  run <manifest.json>              Run a pack from a caller-supplied steps file (--lock, --parameters,
                                   --steps, --snapshot, --key, --checks, --claims, --approval, --root, --json)

Options:
  --dir <path>        For list: a local pack folder; repeat to read several
  --lock <file>       For verify and run: the reviewed lock the manifest must match
  --parameters <file> For run: a JSON object from input name to value
  --steps <file>      For run: a JSON object from step id to { outputs, evidence }
  --checks <file>     For run: a JSON object from check id to passed, failed, or skipped
  --claims <file>     For run: a JSON array of release claims linked to acceptance checks
  --approval <value>  For run: approved or rejected, for a pack with the human policy
  --snapshot <sha256> For run: the pinned build snapshot
  --key <text>        For run: the idempotency key that names the durable task
  --root <dir>        For run: the site root that holds .mizzen; defaults to .
  --json              Print the machine result instead of text
`;

/** Lists the shipped and local packs in stable order. */
async function list(args: readonly string[], io: WorkflowIo): Promise<number> {
  const { positionals, values, json, error } = parseFlags(args, ["dir"], ["json"]);
  if (error !== undefined) return usageError(error, io);
  const dirs = values.get("dir") ?? [];
  const result = await discoverWorkflowPacks({
    ...(positionals[0] === undefined ? {} : { root: resolve(positionals[0]) }),
    ...(dirs.length === 0 ? {} : { dirs: dirs.map((dir) => resolve(dir)) }),
  });
  if (json) {
    io.write(`${JSON.stringify(result, undefined, 2)}\n`);
  } else {
    for (const pack of result.packs) {
      io.write(`${pack.manifest.id}@${pack.manifest.packVersion}\t${pack.source}\t${pack.origin}\n`);
    }
  }
  for (const problem of result.problems) io.error(problemLine(problem));
  return result.problems.length === 0 ? 0 : 1;
}

/** Validates a manifest, and checks it against its lock when one is given. */
async function verify(args: readonly string[], io: WorkflowIo): Promise<number> {
  const { positionals, values, json, error } = parseFlags(args, ["lock"], ["json"]);
  if (error !== undefined) return usageError(error, io);
  const file = positionals[0];
  if (file === undefined) return usageError("verify needs a manifest file", io);
  const manifest = await readManifest(file, io);
  if (manifest === undefined) return 1;

  const problems: string[] = [];
  const lockFile = values.get("lock")?.[0];
  if (lockFile !== undefined) {
    const lock = await readLock(lockFile, io);
    if (lock === undefined) return 1;
    problems.push(...verifyWorkflowPackLock(manifest, lock).map(problemLine));
  }
  for (const problem of problems) io.error(problem);
  if (problems.length === 0) {
    io.write(`${json ? JSON.stringify({ valid: true, id: manifest.id, version: manifest.packVersion }, undefined, 2) : `${manifest.id}@${manifest.packVersion}: ok`}\n`);
  }
  return problems.length === 0 ? 0 : 1;
}

/** Runs a pack from the caller's step results. */
async function run(args: readonly string[], io: WorkflowIo): Promise<number> {
  const { positionals, values, json, error } = parseFlags(
    args,
    ["lock", "parameters", "steps", "checks", "claims", "approval", "snapshot", "key", "root"],
    ["json"],
  );
  if (error !== undefined) return usageError(error, io);
  const file = positionals[0];
  if (file === undefined) return usageError("run needs a manifest file", io);
  for (const required of ["lock", "parameters", "steps", "snapshot", "key"]) {
    if (values.get(required)?.[0] === undefined) return usageError(`run needs --${required}`, io);
  }
  const approval = values.get("approval")?.[0];
  if (approval !== undefined && approval !== "approved" && approval !== "rejected") {
    return usageError("--approval must be approved or rejected", io);
  }

  const manifest = await readManifest(file, io);
  if (manifest === undefined) return 1;
  const lock = await readLock(values.get("lock")![0]!, io);
  if (lock === undefined) return 1;
  const parameters = await readJson(values.get("parameters")![0]!, io);
  const steps = await readJson(values.get("steps")![0]!, io);
  const checks = await optionalJson(values.get("checks")?.[0], io);
  const claims = await optionalJson(values.get("claims")?.[0], io);

  const result = await runWorkflowPack({
    root: resolve(values.get("root")?.[0] ?? "."),
    manifest,
    lock,
    parameters,
    snapshot: values.get("snapshot")![0]!,
    taskKey: values.get("key")![0]!,
    owner: "mizzen-cli",
    leaseTtlMs: 60_000,
    nowMs: () => Date.now(),
    execute: (step) => stepResultOf(steps, step.id),
    ...(checks === undefined ? {} : { checks: checks as Record<string, "passed" | "failed" | "skipped"> }),
    ...(claims === undefined ? {} : { claims: claims as readonly WorkflowClaim[] }),
    ...(approval === undefined ? {} : { approval }),
  });

  if (json) {
    io.write(`${JSON.stringify(result, undefined, 2)}\n`);
  } else {
    io.write(`status: ${result.success ? "success" : "failed"}\n`);
    io.write(`applied: ${result.applied.join(", ") || "none"}\n`);
    io.write(`skipped: ${result.skipped.join(", ") || "none"}\n`);
    for (const output of result.outputs) {
      io.write(`output: ${output.id} ${output.refs.join(", ") || "none"} evidence=${output.evidence.join(", ") || "none"}\n`);
    }
  }
  for (const problem of result.problems) io.error(problemLine(problem));
  return result.success ? 0 : 1;
}

/** One step's result from the caller's file; a missing step is refused by name. */
function stepResultOf(steps: unknown, id: string): WorkflowStepResult {
  const record = isRecord(steps) ? steps[id] : undefined;
  if (!isRecord(record) || !isRecord(record.outputs) || !Array.isArray(record.evidence)) {
    throw new Error(`the steps file has no result for step \`${id}\`; supply its outputs and evidence`);
  }
  return { outputs: record.outputs as Record<string, string>, evidence: record.evidence as string[] };
}

/** Reads and validates one manifest. */
async function readManifest(file: string, io: WorkflowIo) {
  const value = await readJson(file, io);
  if (value === undefined) return undefined;
  const parsed = parseWorkflowPackManifest(value);
  if (parsed.manifest !== undefined) return parsed.manifest;
  for (const problem of parsed.problems) io.error(problemLine(problem));
  return undefined;
}

/** Reads and validates one lock. */
async function readLock(file: string, io: WorkflowIo): Promise<WorkflowPackLock | undefined> {
  const value = await readJson(file, io);
  if (value === undefined) return undefined;
  const parsed = parseWorkflowPackLock(value);
  if (parsed.lock !== undefined) return parsed.lock;
  for (const problem of parsed.problems) io.error(problemLine(problem));
  return undefined;
}

/** Reads one JSON file, reporting a read or parse failure once. */
async function readJson(file: string, io: WorkflowIo): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(resolve(file), "utf8");
  } catch (error) {
    io.error(`mizzen workflow: cannot read \`${file}\`: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    io.error(`mizzen workflow: \`${file}\` is not valid JSON`);
    return undefined;
  }
}

/** Reads an optional JSON file. */
async function optionalJson(file: string | undefined, io: WorkflowIo): Promise<unknown> {
  return file === undefined ? undefined : readJson(file, io);
}

/** A usage error on stderr, with exit 2. */
function usageError(message: string, io: WorkflowIo): number {
  io.error(`mizzen workflow: ${message}`);
  return 2;
}

/** One problem as a CLI line. */
function problemLine(problem: { path: string; code: string; message: string }): string {
  return `${problem.path === "" ? "/" : problem.path}: ${problem.message} (${problem.code})`;
}

/** True for a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Splits positionals, value flags, and boolean flags; an unknown flag or missing value is an error. */
function parseFlags(
  args: readonly string[],
  valueFlags: readonly string[],
  booleanFlags: readonly string[],
): {
  positionals: string[];
  values: Map<string, string[]>;
  json: boolean;
  error?: string;
} {
  const positionals: string[] = [];
  const values = new Map<string, string[]>();
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (booleanFlags.includes(arg.slice(2)) && arg.startsWith("--")) {
      json = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      if (!valueFlags.includes(name)) return { positionals, values, json, error: `unknown option --${name}` };
      const value = args[index + 1];
      if (value === undefined) return { positionals, values, json, error: `--${name} needs a value` };
      index += 1;
      values.set(name, [...(values.get(name) ?? []), value]);
      continue;
    }
    positionals.push(arg);
  }
  return { positionals, values, json };
}
