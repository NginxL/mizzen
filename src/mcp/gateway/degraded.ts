/**
 * Safe degraded reads (#1851).
 *
 * When an optional writer or provider fails, a session may still read the snapshot it pinned, but it reads it
 * read-only and the caller is told the mode explicitly. The policy decision is made first and unchanged: a read the
 * policy denies stays denied, and no content is returned. A healthy snapshot is required; a missing one is not served.
 */
import type { AccessDecision } from "../../contracts/permissions.ts";

/** Which optional dependency failed. A string is the stable reason a report shows. */
export interface DegradedCauses {
  readonly writer?: string;
  readonly provider?: string;
}

/** The status a CLI or renderer receives. */
export interface DegradedStatus {
  readonly version: 1;
  readonly status: "healthy" | "degraded";
  /** The pinned snapshot every read uses. */
  readonly snapshot: string;
  /** Why the mode is degraded, in the fixed writer-then-provider order; empty when healthy. */
  readonly reasons: readonly string[];
  /** True while a degraded session may only read. */
  readonly readOnly: boolean;
}

/** One read through the degraded gate. */
export interface DegradedRead {
  readonly status: DegradedStatus;
  /** True only when the policy allowed the read and the snapshot is present. */
  readonly allowed: boolean;
  readonly decision: AccessDecision;
  /** The page or record text, present exactly when `allowed` is true. */
  readonly content?: string;
}

/** The status for one snapshot and its failed optional dependencies. */
export function degradedStatus(snapshot: string, causes: DegradedCauses = {}): DegradedStatus {
  const reasons = [causes.writer, causes.provider].flatMap((reason) => (reason === undefined || reason.trim() === "" ? [] : [reason.trim()]));
  return {
    version: 1,
    status: reasons.length === 0 ? "healthy" : "degraded",
    snapshot,
    reasons,
    readOnly: reasons.length > 0,
  };
}

/**
 * Serves an authorized read on a healthy snapshot while a writer or provider is down. The policy is not relaxed: a
 * denied or snapshotless read returns no content, even in degraded mode.
 */
export function degradedRead(input: {
  readonly snapshot: string;
  readonly causes?: DegradedCauses;
  readonly decision: AccessDecision;
  readonly read: () => string;
}): DegradedRead {
  const status = degradedStatus(input.snapshot, input.causes);
  if (!input.decision.allowed || status.snapshot.trim() === "") return { status, allowed: false, decision: input.decision };
  return { status, allowed: true, decision: input.decision, content: input.read() };
}
