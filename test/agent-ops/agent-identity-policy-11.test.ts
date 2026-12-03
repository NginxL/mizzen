import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessPolicy, AgentIdentity } from "../../src/contracts/permissions.ts";
import { auditLine } from "../../src/permissions/audit.ts";
import { auditOf, decideAccess } from "../../src/permissions/evaluate.ts";
import { agentSessionId, startAgentSession } from "../../src/permissions/identity.ts";
import { decideLocked, policyLockOf, sessionMatchesPolicy } from "../../src/permissions/lock.ts";
import { accessPolicyFingerprint, parseAccessPolicy } from "../../src/permissions/policy.ts";

const agent: AgentIdentity = { agent: "agent-a", client: "cli/1.0", credential: "key-a" };

function policy(value: Record<string, unknown>): AccessPolicy {
  const result = parseAccessPolicy({ version: 1, ...value });
  assert.equal(result.problems.length, 0, JSON.stringify(result.problems));
  assert.ok(result.policy !== undefined);
  return result.policy;
}

const pinned = policy({ read: { pages: ["docs/**"] } });
const base = {
  capability: "read" as const,
  task: "task-a",
  snapshot: "snapshot-a",
  actor: agent,
  resource: { kind: "page" as const, id: "docs/guide.md" },
};

test("the session records the policy version and digest", () => {
  const session = startAgentSession(agent, "Read the guide.", pinned);
  assert.deepEqual(session.policyLock, { version: pinned.version, hash: accessPolicyFingerprint(pinned) });
  assert.deepEqual(session.policyLock, policyLockOf(pinned));
  assert.equal(sessionMatchesPolicy(session, pinned), true);
  assert.equal(session.id, agentSessionId(agent));
});

test("replaying identical policy and inputs yields the same outcome", () => {
  const session = startAgentSession(agent, "Read the guide.", pinned);
  const lock = session.policyLock!;
  const first = decideLocked(pinned, lock, base);
  const replay = decideLocked(pinned, lock, base);
  assert.deepEqual(replay, first);
  assert.deepEqual(auditLine(auditOf(pinned, base, replay)), auditLine(auditOf(pinned, base, first)));
});

test("a changed policy no longer matches the session lock", () => {
  const session = startAgentSession(agent, "Read the guide.", pinned);
  const changed = policy({ read: { pages: ["other/**"] } });
  assert.equal(sessionMatchesPolicy(session, changed), false);
  const decision = decideLocked(changed, session.policyLock!, base);
  assert.equal(decision.allowed, false);
  assert.equal(decision.rule, "policy.lock");
  assert.equal(decideAccess(changed, base).rule, "read.pages");
});
