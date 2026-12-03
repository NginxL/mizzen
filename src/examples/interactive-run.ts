/**
 * The local runner of an interactive example (#1884): one declared command runs in the sandbox from the example
 * folder under the declaration's approved profile, and the run leaves a verifiable receipt. The runner never reads the
 * network or the source folder on its own: the profile alone decides what the command may reach.
 */
import { join } from "node:path";
import type { AccessPolicyProblem, SandboxReceipt, SandboxRunStatus } from "../contracts/permissions.ts";
import { runSandbox } from "../runtime/sandbox.ts";
import type { ExampleDeclaration } from "./interactive.ts";

/** What one run of a declared example produced. */
export interface InteractiveRunResult {
  readonly status: SandboxRunStatus;
  /** Present exactly when the profile was valid and the sandbox recorded a result. */
  readonly receipt?: SandboxReceipt;
  readonly stdout: string;
  readonly stderr: string;
  readonly problems: readonly AccessPolicyProblem[];
  /** The pinned inputs the lock records, repeated here so a receipt is read beside them. */
  readonly runtime: ExampleDeclaration["runtime"];
  readonly dependencies: Readonly<Record<string, string>>;
}

/** Runs a declaration's command in the sandbox from its folder. */
export async function runInteractiveExample(options: {
  /** Absolute site source folder; the declaration's `dir` is resolved under it. */
  readonly sourceDir: string;
  readonly declaration: ExampleDeclaration;
  readonly signal?: AbortSignal;
}): Promise<InteractiveRunResult> {
  const { declaration } = options;
  const result = await runSandbox({
    profile: declaration.runner.profile,
    source: join(options.sourceDir, declaration.dir),
    command: declaration.runner.command,
    args: declaration.runner.args,
    ...(declaration.runner.env === undefined ? {} : { env: declaration.runner.env }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  return {
    status: result.status,
    ...(result.receipt === undefined ? {} : { receipt: result.receipt }),
    stdout: result.stdout,
    stderr: result.stderr,
    problems: result.problems,
    runtime: declaration.runtime,
    dependencies: declaration.dependencies,
  };
}
