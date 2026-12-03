import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessGrant, AccessPolicy, AgentDelegation, AgentIdentity } from "../../src/contracts/permissions.ts";
import { decideAccess } from "../../src/permissions/evaluate.ts";
import { accessPolicyFingerprint, parseAccessPolicy } from "../../src/permissions/policy.ts";
import { startAgentSession } from "../../src/permissions/identity.ts";

const agent: AgentIdentity = { agent: "agent-writer", client: "cli/1.0", credential: "key-writer" };
const delegator: AgentDelegation = { kind: "person", id: "person-1", grant: "policy:parent" };

const policy: AccessPolicy = (() => {
  const result = parseAccessPolicy({
    version: 1,
    capabilities: { read: true, write: true },
    write: { paths: ["docs/**"], scope: { files: ["docs/**"] } },
    approvals: { write: true },
  });
  assert.equal(result.problems.length, 0, JSON.stringify(result.problems));
  assert.ok(result.policy !== undefined);
  return result.policy;
})();

function grant(extra: Partial<AccessGrant> = {}): AccessGrant {
  return {
    id: "grant-1",
    capability: "write",
    principal: delegator.id,
    decision: "approved",
    reason: "Approved for the guide.",
    snapshot: "snapshot-a",
    policy: accessPolicyFingerprint(policy),
    files: ["docs/guide.md"],
    actor: agent.agent,
    delegator: delegator.id,
    ...extra,
  };
}

function request(now?: string) {
  return {
    capability: "write" as const,
    task: "task-a",
    snapshot: "snapshot-a",
    actor: agent,
    delegator,
    path: "docs/guide.md",
    scope: { pages: [], blocks: [], collections: [], files: ["docs/guide.md"] },
    ...(now === undefined ? {} : { now }),
  };
}

test("an expired grant fails a fresh connection and a resumed session", () => {
  const session = startAgentSession(agent, "Edit the guide.");
  const resumed = { ...session, id: session.id };
  assert.equal(resumed.id, session.id);
  const expiring = [grant({ expiresAt: "2026-01-02T00:00:00Z" })];
  assert.equal(decideAccess(policy, { ...request("2026-01-01T00:00:00Z"), approvals: expiring }).allowed, true);
  assert.equal(decideAccess(policy, { ...request("2026-01-02T00:00:00Z"), approvals: expiring }).rule, "approval.expired");
  assert.equal(decideAccess(policy, { ...request("2026-02-01T00:00:00Z"), approvals: expiring }).rule, "approval.expired");
});

test("a revoked grant fails even before its expiry", () => {
  const revoked = [grant({ revokedAt: "2026-01-01T06:00:00Z", expiresAt: "2027-01-01T00:00:00Z" })];
  const decision = decideAccess(policy, { ...request("2026-01-01T00:00:00Z"), approvals: revoked });
  assert.equal(decision.allowed, false);
  assert.equal(decision.rule, "approval.revoked");
});
