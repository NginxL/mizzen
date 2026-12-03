/**
 * The gateway health report: transport, project, snapshot, queue, sessions, and the negotiated contract as fixed
 * machine-readable fields. It copies only the fields below, so a credential, a host, a path, or any other value a
 * caller adds can never reach a response.
 *
 * An unhealthy session is never reported as ready: `ready` is true only when the status is `healthy`.
 */

/** Where the server listens, as the report names it. */
export type HealthTransport = "stdio" | "loopback" | "remote";

export interface HealthInput {
  readonly transport: HealthTransport;
  /** The project this gateway serves. */
  readonly project: string;
  /** The build hash every read is pinned to; empty before a first build. */
  readonly snapshot: string;
  readonly asOf?: string;
  /** The contract versions and the capability names both sides agreed on, and the ones they did not. */
  readonly contract: {
    readonly version: number;
    readonly sessionVersion: number;
    readonly agreed: readonly string[];
    readonly missing: readonly string[];
  };
  readonly queue: {
    readonly running: number;
    readonly waiting: number;
    readonly maxInFlight: number;
    readonly maxQueue: number;
  };
  readonly sessions: { readonly open: number; readonly max: number };
  /** Whether this transport authenticated the caller; a remote transport without one is unhealthy. */
  readonly authenticated: boolean;
  /** Optional writers or providers that failed; each reason makes the report degraded but still readable. */
  readonly degraded?: readonly string[];
}

export interface HealthReport {
  readonly status: "healthy" | "degraded" | "unhealthy";
  /** True only for a healthy session; a degraded or unhealthy one is never ready. */
  readonly ready: boolean;
  readonly transport: { readonly kind: HealthTransport; readonly remote: boolean };
  readonly project: string;
  readonly snapshot: string;
  readonly asOf?: string;
  readonly contract: HealthInput["contract"];
  readonly queue: HealthInput["queue"];
  readonly sessions: HealthInput["sessions"];
  readonly problems: readonly string[];
  /** Reasons the mode is degraded but reads may continue; empty when healthy. */
  readonly degraded: readonly string[];
}

/** Builds the report; deterministic for the same input. */
export function healthReport(input: HealthInput): HealthReport {
  const problems: string[] = [];
  if (input.snapshot === "") problems.push("The site has not been built yet.");
  if (input.transport === "remote" && !input.authenticated) problems.push("A remote transport needs an authenticated caller.");
  if (input.queue.waiting > input.queue.maxQueue) problems.push("The wait queue is over its limit.");
  if (input.sessions.open > input.sessions.max) problems.push("More sessions are open than the limit allows.");
  const degraded = [...(input.degraded ?? [])].map((reason) => reason.trim()).filter((reason) => reason !== "");
  const status =
    problems.length > 0
      ? "unhealthy"
      : degraded.length > 0 || input.queue.waiting > 0 || input.contract.missing.length > 0
        ? "degraded"
        : "healthy";
  return {
    status,
    ready: status === "healthy",
    transport: { kind: input.transport, remote: input.transport === "remote" },
    project: input.project,
    snapshot: input.snapshot,
    ...(input.asOf === undefined ? {} : { asOf: input.asOf }),
    contract: input.contract,
    queue: input.queue,
    sessions: input.sessions,
    problems,
    degraded,
  };
}
