/**
 * The lease that lets one agent advance one durable task.
 *
 * A lease names one owner and an expiry supplied by the caller, never by a clock in this module.
 * Only the owner can renew it or commit a step, and an expired lease cannot commit either: a new
 * agent must first acquire a new generation. A live lease held by another agent is refused, so two
 * processes cannot silently overwrite each other's checkpoint.
 */
import type { DurableTaskState } from "../contracts/durable.ts";
import type { TaskProblem } from "../contracts/task.ts";
import {
  durableIsTerminal,
  parseDurableTaskState,
  sealDurableState,
} from "./durable.ts";

/** What acquiring or renewing a lease needs. */
export interface DurableLeaseInput {
  /** The one agent that may advance the task. */
  readonly owner: string;
  /** Milliseconds since the epoch, supplied by the caller. */
  readonly nowMs: number;
  /** How long the lease stays live from `nowMs`; must be positive. */
  readonly ttlMs: number;
}

/** The identity and time a progress write presents. */
export interface DurableLeaseGuard {
  readonly owner: string;
  readonly nowMs: number;
}

/** A state transition's result. */
export interface DurableStateResult {
  /** The next state; present exactly when `problems` is empty. */
  readonly state?: DurableTaskState;
  /** Why the change was refused; empty on success. */
  readonly problems: readonly TaskProblem[];
}

/** Acquires a live lease, taking over an expired one with the next generation. */
export function acquireDurableLease(
  state: DurableTaskState,
  input: DurableLeaseInput,
): DurableStateResult {
  const problems = leaseInputProblems(input);
  if (durableIsTerminal(state.status)) {
    problems.push({
      path: "/status",
      code: "durable.terminal",
      message: `Task \`${state.taskId}\` is \`${state.status}\`; a terminal task takes no lease.`,
    });
  }

  const current = state.lease;
  const live = current !== null && input.nowMs < current.expiresAt;
  if (live && current.owner !== input.owner) {
    problems.push({
      path: "/lease/owner",
      code: "durable.lease-held",
      message: `Lease for task \`${state.taskId}\` is held by \`${current.owner}\` until ${current.expiresAt}; \`${input.owner}\` cannot take it while it is live.`,
    });
  }
  if (problems.length > 0) return { problems };

  const owner = input.owner.trim();
  const generation = current === null || live ? current?.generation ?? 0 : current.generation + 1;
  return parseState({
    ...state,
    status: state.status === "ready" ? "running" : state.status,
    lease: {
      owner,
      generation,
      issuedAt: input.nowMs,
      expiresAt: input.nowMs + input.ttlMs,
    },
  });
}

/** Extends a live lease for its current owner. */
export function renewDurableLease(
  state: DurableTaskState,
  input: DurableLeaseInput,
): DurableStateResult {
  const problems = leaseInputProblems(input);
  const lease = state.lease;
  if (lease === null) {
    problems.push({
      path: "/lease",
      code: "durable.lease-missing",
      message: "This task has no lease to renew; acquire one first.",
    });
  } else {
    if (lease.owner !== input.owner.trim()) {
      problems.push({
        path: "/lease/owner",
        code: "durable.lease-owner",
        message: `Lease for task \`${state.taskId}\` belongs to \`${lease.owner}\`; \`${input.owner}\` cannot renew it.`,
      });
    }
    if (input.nowMs >= lease.expiresAt) {
      problems.push({
        path: "/lease/expiresAt",
        code: "durable.lease-expired",
        message: `Lease for task \`${state.taskId}\` expired at ${lease.expiresAt}; acquire a new generation instead.`,
      });
    }
  }
  if (durableIsTerminal(state.status)) {
    problems.push({
      path: "/status",
      code: "durable.terminal",
      message: `Task \`${state.taskId}\` is \`${state.status}\`; a terminal task holds no lease.`,
    });
  }
  if (problems.length > 0) return { problems };

  return parseState({
    ...state,
    lease: {
      ...lease!,
      expiresAt: input.nowMs + input.ttlMs,
    },
  });
}

/** True while the state holds a lease with time left at `nowMs`. */
export function durableLeaseIsLive(state: DurableTaskState, nowMs: number): boolean {
  return state.lease !== null && nowMs < state.lease.expiresAt;
}

/** Every reason this guard cannot advance the task; empty when the lease is live and owned. */
export function durableLeaseProblems(
  state: DurableTaskState,
  guard: DurableLeaseGuard,
): readonly TaskProblem[] {
  const problems: TaskProblem[] = [];
  if (guard.owner.trim() === "") {
    problems.push({
      path: "/lease/owner",
      code: "durable.lease-owner",
      message: "A progress write needs the non-empty owner that holds the lease.",
    });
  }
  if (!Number.isInteger(guard.nowMs) || guard.nowMs < 0) {
    problems.push({
      path: "/lease/nowMs",
      code: "durable.lease-time",
      message: "A progress write needs `nowMs` as a non-negative whole number.",
    });
  }
  const lease = state.lease;
  if (lease === null) {
    problems.push({
      path: "/lease",
      code: "durable.lease-required",
      message: "A progress write needs a live lease; acquire one before committing a step.",
    });
    return problems;
  }
  if (lease.owner !== guard.owner.trim()) {
    problems.push({
      path: "/lease/owner",
      code: "durable.lease-owner",
      message: `Lease for task \`${state.taskId}\` belongs to \`${lease.owner}\`; \`${guard.owner}\` cannot write its checkpoint.`,
    });
  }
  if (guard.nowMs >= lease.expiresAt) {
    problems.push({
      path: "/lease/expiresAt",
      code: "durable.lease-expired",
      message: `Lease for task \`${state.taskId}\` expired at ${lease.expiresAt}; renew it or acquire a new generation.`,
    });
  }
  return problems;
}

/** Checks a lease input, appending one problem per invalid value. */
function leaseInputProblems(input: DurableLeaseInput): TaskProblem[] {
  const problems: TaskProblem[] = [];
  if (input.owner.trim() === "" || input.owner.length > 200) {
    problems.push({
      path: "/lease/owner",
      code: "durable.lease-owner",
      message: "A lease owner must be a non-empty name of at most 200 characters.",
    });
  }
  if (!Number.isInteger(input.nowMs) || input.nowMs < 0) {
    problems.push({
      path: "/lease/nowMs",
      code: "durable.lease-time",
      message: "A lease needs `nowMs` as a non-negative whole number.",
    });
  }
  if (!Number.isInteger(input.ttlMs) || input.ttlMs <= 0) {
    problems.push({
      path: "/lease/ttlMs",
      code: "durable.lease-ttl",
      message: "A lease needs a positive whole-number `ttlMs`.",
    });
  }
  return problems;
}

/** Seals and parses a state, returning it only when every rule holds. */
function parseState(state: DurableTaskState): DurableStateResult {
  const parsed = parseDurableTaskState(sealDurableState(state));
  return parsed.state === undefined ? { problems: parsed.problems } : { state: parsed.state, problems: [] };
}
