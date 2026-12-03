import type { AuditDocument } from "../src/contracts/trace.ts";
import { AuditRecorder } from "../src/trace/audit.ts";
import { taskSnapshot } from "../src/tasks/snapshot.ts";

/** A synthetic credential the export must never carry. */
export const AUDIT_SECRET = "sk-live-SYNTHETIC0001";

/** The snapshot every audit fixture is pinned to. */
export const AUDIT_SNAPSHOT = taskSnapshot({
  content: "a".repeat(64),
  data: "b".repeat(64),
  config: "c".repeat(64),
  tooling: "d".repeat(64),
});

/** The task every audit fixture records against. */
export const AUDIT_TASK = { id: "e".repeat(64), goal: "Publish the install guide" };

/** The agent and the person it acts for. */
export const AUDIT_ACTOR = { agent: "agent-writer", client: "cli/1.0" };
export const AUDIT_DELEGATOR = { kind: "person", id: "person-armin", grant: "f".repeat(64) } as const;

/** Every measurement known, so a usage total can be proven against the fixture. */
const USAGE = { durationMs: 12, inputTokens: 100, outputTokens: 20, toolCalls: 1, cpuMs: 5, memoryBytes: 1024 };

/** One ledger with an allowed read, an allowed edit, a denied execution, and a failed publication. */
export function auditFixture(): AuditDocument {
  const recorder = new AuditRecorder();
  recorder.append({
    task: AUDIT_TASK,
    session: "session-install",
    actor: AUDIT_ACTOR,
    delegator: AUDIT_DELEGATOR,
    action: "read",
    capability: "read",
    resource: "docs/install.md",
    repository: "velella-sh/mizzen",
    policy: "policy.read-public",
    snapshot: AUDIT_SNAPSHOT.id,
    outcome: "allowed",
    receipt: "read.receipt.json",
    reason: `The operator pasted token=${AUDIT_SECRET} by mistake.`,
    usage: USAGE,
    at: "2026-03-01T10:00:00Z",
  });
  recorder.append({
    task: AUDIT_TASK,
    session: "session-install",
    actor: AUDIT_ACTOR,
    delegator: AUDIT_DELEGATOR,
    action: "propose-edit",
    capability: "write",
    resource: "docs/install.md",
    repository: "velella-sh/mizzen",
    policy: "policy.write-scope",
    snapshot: AUDIT_SNAPSHOT.id,
    outcome: "allowed",
    receipt: "edit.proof.json",
    usage: { ...USAGE, durationMs: 25 },
    at: "2026-03-01T10:01:00Z",
  });
  recorder.append({
    task: AUDIT_TASK,
    session: "session-install",
    actor: AUDIT_ACTOR,
    delegator: AUDIT_DELEGATOR,
    action: "execute",
    capability: "execute",
    resource: "runner/doctor",
    repository: "velella-sh/mizzen",
    policy: "policy.execute-grant",
    snapshot: AUDIT_SNAPSHOT.id,
    outcome: "denied",
    reason: "The policy does not grant execute.",
    usage: { ...USAGE, durationMs: 0, toolCalls: 0 },
    at: "2026-03-01T10:02:00Z",
  });
  recorder.append({
    task: AUDIT_TASK,
    session: "session-install",
    actor: AUDIT_ACTOR,
    delegator: AUDIT_DELEGATOR,
    action: "propose-publish",
    capability: "publish",
    resource: "site",
    repository: "velella-sh/mizzen",
    policy: "policy.publish-ready",
    snapshot: AUDIT_SNAPSHOT.id,
    outcome: "failed",
    reason: "The readiness gate failed.",
    usage: { ...USAGE, durationMs: 40 },
    at: "2026-03-01T10:03:00Z",
  });
  return recorder.document();
}

/** A deep copy of a ledger, safe to edit in a test. */
export function auditCopy(audit: AuditDocument = auditFixture()): Record<string, any> {
  return JSON.parse(JSON.stringify(audit)) as Record<string, any>;
}
