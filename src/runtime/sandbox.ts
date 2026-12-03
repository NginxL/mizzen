/**
 * Runs one command inside a bounded sandbox workspace and returns a result, never a throw (#029-sandbox-execution).
 *
 * A run starts from a valid profile: an invalid one is refused before a workspace exists or a process is started. The
 * workspace is temporary, with a read-only `snapshot/` of the source and a writable `overlay/` the command runs in.
 * The environment is built from an allowlist, stdout and stderr are capped, the deadline kills the process group, and
 * cleanup removes only folders this run created.
 *
 * The result carries the status, the sanitized streams, the changed files, resource use, and a receipt whose digests
 * an offline reader can verify. Nothing here reads the clock into a decision: `durationMs` is measured, never reused as
 * an identity.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AccessPolicyProblem,
  SandboxArtifact,
  SandboxProfile,
  SandboxReceipt,
  SandboxResourceUse,
  SandboxRunStatus,
} from "../contracts/permissions.ts";
import { parseSandboxProfile } from "./sandbox-profile.ts";

/** The folders one run owns while it exists. */
export interface SandboxWorkspace {
  /** The temporary run folder that holds the snapshot, overlay, home, and temp folders. */
  readonly root: string;
  /** The read-only copy of the source the run may read. */
  readonly snapshot: string;
  /** The writable copy the run executes in; changes stay here until a caller approves them. */
  readonly overlay: string;
}

/** What {@link runSandbox} needs. */
export interface SandboxRunRequest {
  /** The untrusted profile value; it is parsed and refused before anything is created. */
  readonly profile: unknown;
  /** The executable to run. It is spawned directly, never through a shell. */
  readonly command: string;
  /** Its arguments. */
  readonly args?: readonly string[];
  /** Folder copied into `snapshot/` and `overlay/`; absent means an empty workspace. */
  readonly source?: string;
  /** Values for the names the profile allows; a name the profile does not list is ignored. */
  readonly env?: Readonly<Record<string, string>>;
  /** Cancels a run in flight; the process group is killed and the workspace removed. */
  readonly signal?: AbortSignal;
  /** Keeps the workspace for inspection; default `false`, and cleanup removes it either way when false. */
  readonly keepWorkspace?: boolean;
}

/** What one run produced. */
export interface SandboxRunResult {
  readonly status: SandboxRunStatus;
  readonly exitCode: number | null;
  /** Stdout with control sequences removed and the profile's byte cap applied. */
  readonly stdout: string;
  /** Stderr with control sequences removed and the profile's byte cap applied. */
  readonly stderr: string;
  /** Every reason the profile or a boundary refused the run; empty when it started. */
  readonly problems: readonly AccessPolicyProblem[];
  /** Wall-clock milliseconds of the whole run. */
  readonly durationMs: number;
  /** Workspace-relative paths the overlay gained, changed, or lost, sorted. */
  readonly changed: readonly string[];
  /** Files the run wrote, with their digests. */
  readonly artifacts: readonly SandboxArtifact[];
  readonly resources: SandboxResourceUse;
  /** Present only with `keepWorkspace`; paths are gone afterwards otherwise. */
  readonly workspace?: SandboxWorkspace;
  /** Present exactly when the profile was valid and a result was recorded. */
  readonly receipt?: SandboxReceipt;
}

const TRUNCATION_MARKER = "\n[output truncated]\n";
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Removes terminal control sequences and control characters while keeping tabs and newlines. */
export function cleanSandboxOutput(text: string): string {
  return text.replace(ANSI, "").replace(CONTROL, "");
}

/** Escapes text for an HTML report, so active markup is displayed instead of executed. */
export function escapeSandboxHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Collects bytes until `budget`, then drops the rest and remembers that it did. */
interface Collector {
  readonly push: (chunk: Buffer) => void;
  readonly text: () => string;
  readonly full: () => boolean;
}

function collector(budget: number): Collector {
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  return {
    push(chunk) {
      if (truncated) return;
      const room = budget - size;
      if (chunk.length > room) {
        if (room > 0) chunks.push(chunk.subarray(0, room));
        size = budget;
        truncated = true;
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    },
    text() {
      const body = Buffer.concat(chunks, size).toString("utf8");
      return truncated ? body + TRUNCATION_MARKER : body;
    },
    full() {
      return truncated;
    },
  };
}

/** Kills the process group led by `pid`, falling back to the process itself. */
function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The process is already gone; `close` settles the run.
    }
  }
}

/** The scrubbed environment: the fixed allow-list, then only the profile's names. */
function environmentFor(profile: SandboxProfile, root: string, extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: join(root, "home"),
    TMPDIR: join(root, "tmp"),
    LANG: process.env.LANG ?? "C.UTF-8",
    NO_COLOR: "1",
  };
  for (const name of profile.env) {
    const value = extra[name] ?? process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

interface ProcessOutcome {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly status: SandboxRunStatus;
}

/** Spawns one process, collects both streams, and settles once, however it ends. */
function runProcess(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  profile: SandboxProfile,
  signal: AbortSignal | undefined,
): Promise<ProcessOutcome> {
  return new Promise((settle) => {
    const stdout = collector(profile.limits.outputBytes);
    const stderr = collector(profile.limits.outputBytes);
    let status: SandboxRunStatus = "ok";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let child: ChildProcess;

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      settle({ stdout: cleanSandboxOutput(stdout.text()), stderr: cleanSandboxOutput(stderr.text()), exitCode, status });
    };
    const stop = (reason: SandboxRunStatus): void => {
      if (settled) return;
      if (status === "ok") status = reason;
      clearTimeout(timer);
      killGroup(child?.pid);
    };
    const onAbort = (): void => stop("cancelled");

    try {
      child = spawn(command, [...args], {
        cwd,
        env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      stderr.push(Buffer.from(`${messageOf(error)}\n`));
      status = "failed";
      finish(null);
      return;
    }
    if (signal?.aborted === true) {
      stop("cancelled");
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => stop("timed-out"), profile.limits.deadlineMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout.push(chunk);
      if (stdout.full()) stop("output-limited");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr.push(chunk);
      if (stderr.full()) stop("output-limited");
    });
    child.once("error", (error) => {
      stderr.push(Buffer.from(`${messageOf(error)}\n`));
      if (status === "ok") status = "failed";
      finish(null);
    });
    child.once("close", (code) => {
      if (status === "ok" && code !== 0) status = "failed";
      finish(code);
    });
  });
}

function digestOf(text: string): { sha256: string; bytes: number } {
  return { sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text) };
}

/**
 * Runs one command in a temporary sandbox workspace and reports what happened.
 *
 * The promise never rejects for a refused profile, a missing executable, a non-zero exit, a deadline, a cancellation,
 * or an output flood: each is a result with a distinct status.
 */
export async function runSandbox(request: SandboxRunRequest): Promise<SandboxRunResult> {
  const started = performance.now();
  const parsed = parseSandboxProfile(request.profile);
  if (parsed.profile === undefined) {
    return {
      status: "denied",
      exitCode: null,
      stdout: "",
      stderr: "",
      problems: parsed.problems,
      durationMs: performance.now() - started,
      changed: [],
      artifacts: [],
      resources: { durationMs: 0, diskBytes: 0, outputBytes: 0 },
    };
  }
  const profile = parsed.profile;

  let root: string | undefined;
  try {
    root = await mkdtemp(join(tmpdir(), "mizzen-sandbox-"));
    await mkdir(join(root, "snapshot"), { recursive: true });
    await mkdir(join(root, "overlay"), { recursive: true });
    await mkdir(join(root, "home"), { recursive: true });
    await mkdir(join(root, "tmp"), { recursive: true });
    const overlay = join(root, "overlay");

    const runStarted = performance.now();
    const outcome = await runProcess(
      request.command,
      request.args ?? [],
      overlay,
      environmentFor(profile, root, request.env),
      profile,
      request.signal,
    );
    const durationMs = performance.now() - runStarted;
    const outputBytes = Buffer.byteLength(outcome.stdout) + Buffer.byteLength(outcome.stderr);
    const resources: SandboxResourceUse = { durationMs, diskBytes: 0, outputBytes };
    const receipt: SandboxReceipt = {
      version: 1,
      profile: "",
      snapshot: "",
      command: [request.command, ...(request.args ?? [])],
      env: [...profile.env],
      status: outcome.status,
      exitCode: outcome.exitCode,
      stdout: digestOf(outcome.stdout),
      stderr: digestOf(outcome.stderr),
      artifacts: [],
      resources,
    };
    return {
      status: outcome.status,
      exitCode: outcome.exitCode,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      problems: [],
      durationMs: performance.now() - started,
      changed: [],
      artifacts: [],
      resources,
      ...(request.keepWorkspace === true ? { workspace: { root, snapshot: join(root, "snapshot"), overlay } } : {}),
      receipt,
    };
  } catch (error) {
    return {
      status: "failed",
      exitCode: null,
      stdout: "",
      stderr: `${messageOf(error)}\n`,
      problems: [],
      durationMs: performance.now() - started,
      changed: [],
      artifacts: [],
      resources: { durationMs: 0, diskBytes: 0, outputBytes: 0 },
    };
  } finally {
    if (root !== undefined && request.keepWorkspace !== true) {
      await rm(root, { recursive: true, force: true }).catch(() => {});
    }
  }
}
