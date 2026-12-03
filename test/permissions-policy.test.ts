import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessPolicy } from "../src/contracts/permissions.ts";
import {
  ACCESS_OPERATIONS,
  ACCESS_RISK_VERSION,
  accessPolicyFingerprint,
  agentSessionId,
  decideLocked,
  decideOperation,
  defaultAccessPolicy,
  denialOf,
  operationCapability,
  operationRisk,
  omitClassifiedFields,
  parseAccessPolicy,
  parseAgentIdentity,
  policyLockOf,
  sessionMatchesPolicy,
  startAgentSession,
  writeScopeWithin,
} from "../src/permissions/index.ts";
import { auditOf, decideAccess } from "../src/permissions/evaluate.ts";

function parsed(value: unknown): AccessPolicy {
  const result = parseAccessPolicy(value);
  assert.equal(result.problems.length, 0, JSON.stringify(result.problems));
  assert.ok(result.policy !== undefined);
  return result.policy;
}

const request = { task: "task-a", snapshot: "snapshot-a" } as const;

test("a minimal policy fills least-privilege defaults", () => {
  const policy = parsed({ version: 1 });
  assert.deepEqual(policy.capabilities, {
    read: true,
    write: false,
    execute: false,
    network: false,
    publish: false,
  });
  assert.equal(policy.read.public, true);
  assert.deepEqual(policy.write.paths, []);
  assert.deepEqual(policy.check.runners, []);
  assert.deepEqual(policy.network.destinations, []);
  assert.equal(policy.approvals.write, true);
});

test("no policy grants public read only", () => {
  const policy = defaultAccessPolicy();
  assert.equal(decideAccess(policy, { ...request, capability: "read", resource: { kind: "page", id: "guide.md" } }).allowed, true);
  for (const capability of ["write", "execute", "network", "publish"] as const) {
    const decision = decideAccess(policy, { ...request, capability });
    assert.equal(decision.allowed, false);
    assert.equal(decision.rule, `capability.${capability}`);
  }
});

test("a malformed policy reports the JSON Pointer of each problem", () => {
  const missing = parseAccessPolicy({ version: 1, capabilities: { write: true } });
  assert.ok(missing.problems.some((problem) => problem.path === "/capabilities/write" && problem.code === "access-policy.write-unscoped"));
  const unknown = parseAccessPolicy({ version: 1, surprise: true });
  assert.ok(unknown.problems.some((problem) => problem.path === "/surprise"));
  const empty = parseAccessPolicy({ version: 1, capabilities: { execute: true } });
  assert.ok(empty.problems.some((problem) => problem.path === "/capabilities/execute"));
});

test("empty arrays deny rather than allow everything", () => {
  const policy = parsed({
    version: 1,
    read: { collections: [], pages: [] },
  });
  assert.equal(decideAccess(policy, { ...request, capability: "read", resource: { kind: "page", id: "guide.md" } }).allowed, false);
  assert.equal(
    decideAccess(policy, { ...request, capability: "read", resource: { kind: "collection", id: "notes", collection: "notes" } }).allowed,
    false,
  );
});

test("field allowlists are per collection and deny a field left out", () => {
  const policy = parsed({
    version: 1,
    read: { collections: ["notes"], fields: { notes: ["title"] } },
  });
  assert.equal(decideAccess(policy, { ...request, capability: "read", resource: { kind: "field", id: "title", collection: "notes", field: "title" } }).allowed, true);
  assert.equal(decideAccess(policy, { ...request, capability: "read", resource: { kind: "field", id: "secret", collection: "notes", field: "secret" } }).allowed, false);
});

test("a write needs the path and a semantic scope that names the same page", () => {
  const policy = parsed({
    version: 1,
    capabilities: { write: true },
    write: { paths: ["docs/**"], scope: { pages: ["/guide/"] } },
    approvals: { write: false },
  });
  const scope = { pages: ["/guide/"], blocks: [], collections: [], files: ["docs/guide.md"] };
  assert.equal(decideAccess(policy, { ...request, capability: "write", path: "docs/guide.md", scope }).allowed, true);
  assert.equal(decideAccess(policy, { ...request, capability: "write", path: "docs/guide.md", scope: { ...scope, pages: ["/private/"] } }).allowed, false);
  assert.equal(decideAccess(policy, { ...request, capability: "write", path: "other/guide.md", scope }).allowed, false);
  assert.equal(writeScopeWithin(policy.write.scope, scope, "docs/guide.md"), true);
});

test("the same policy always has the same fingerprint", () => {
  const a = parsed({ version: 1, read: { audiences: ["staff"] } });
  const b = parsed({ version: 1, read: { audiences: ["staff"] } });
  assert.equal(accessPolicyFingerprint(a), accessPolicyFingerprint(b));
  const c = parsed({ version: 1, read: { audiences: ["public"] } });
  assert.notEqual(accessPolicyFingerprint(a), accessPolicyFingerprint(c));
});

test("an agent identity keeps three non-empty fields and a stable session id", () => {
  const identity = parseAgentIdentity({ agent: " agent-a ", client: "cli/1.0", credential: "key-1" });
  assert.deepEqual(identity.problems, []);
  assert.deepEqual(identity.identity, { agent: "agent-a", client: "cli/1.0", credential: "key-1" });
  const missing = parseAgentIdentity({ agent: "" });
  assert.deepEqual(missing.identity, undefined);
  assert.deepEqual(
    missing.problems.map((problem) => problem.path),
    ["/agent", "/client", "/credential"],
  );
  assert.equal(parseAgentIdentity(null).problems[0]?.code, "agent-identity.object");
});

test("the same prompt never gives two agents the same session", () => {
  const one = { agent: "agent-a", client: "cli/1.0", credential: "key-1" };
  const two = { agent: "agent-a", client: "cli/1.0", credential: "key-2" };
  const prompt = "Summarize the guide.";
  assert.equal(startAgentSession(one, prompt).id, startAgentSession(one, "Another prompt.").id);
  assert.notEqual(startAgentSession(one, prompt).id, startAgentSession(two, prompt).id);
  assert.equal(agentSessionId(one), startAgentSession(one, prompt).id);
  assert.deepEqual(startAgentSession(one, prompt).prompt, prompt);
});

test("an approval bound to an agent and delegator covers only that pair", () => {
  const policy = parsed({
    version: 1,
    capabilities: { write: true },
    write: { paths: ["docs/**"], scope: { files: ["docs/**"] } },
    approvals: { write: true },
  });
  const actor = { agent: "agent-a", client: "cli/1.0", credential: "key-a" };
  const delegator = { kind: "person" as const, id: "person-1", grant: "policy:abc" };
  const request = {
    capability: "write" as const,
    task: "task-a",
    snapshot: "snapshot-a",
    actor,
    delegator,
    path: "docs/guide.md",
    scope: { pages: [], blocks: [], collections: [], files: ["docs/guide.md"] },
  };
  const grant = {
    id: "grant-1",
    capability: "write" as const,
    principal: "person-1",
    decision: "approved" as const,
    reason: "Approved for the guide.",
    snapshot: "snapshot-a",
    policy: accessPolicyFingerprint(policy),
    files: ["docs/guide.md"],
    actor: "agent-a",
    delegator: "person-1",
  };
  const allowed = decideAccess(policy, { ...request, approvals: [grant] });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.approval, "grant-1");
  for (const changed of [
    { ...request, actor: { ...actor, agent: "agent-b" } },
    { ...request, delegator: { ...delegator, id: "person-2" } },
  ]) {
    const denied = decideAccess(policy, { ...changed, approvals: [grant] });
    assert.equal(denied.allowed, false);
    assert.equal(denied.rule, "approval.scope");
  }
  assert.deepEqual(decideAccess(policy, { ...request, approvals: [grant] }), allowed);
  const audit = auditOf(policy, { ...request, approvals: [grant] }, allowed);
  assert.equal(audit.actor, "agent-a");
  assert.equal(audit.delegator, "person-1");
  assert.equal(audit.approval, "grant-1");
});

test("each gateway operation maps to its own capability", () => {
  const policy = defaultAccessPolicy("task-a");
  const base = { task: "task-a", snapshot: "snapshot-a" };
  assert.deepEqual(
    ACCESS_OPERATIONS.map((operation) => operationCapability(operation)),
    ["read", "write", "execute", "publish"],
  );
  assert.equal(decideOperation(policy, { ...base, operation: "read" }).allowed, true);
  for (const operation of ["propose-edit", "execute", "propose-publish"] as const) {
    const decision = decideOperation(policy, { ...base, operation });
    assert.equal(decision.allowed, false);
    assert.equal(decision.operation, operation);
    assert.equal(decision.rule, `capability.${operationCapability(operation)}`);
  }
});

test("each operation carries its versioned declared risk", () => {
  const declared = ACCESS_OPERATIONS.map((operation) => operationRisk(operation));
  assert.deepEqual(
    declared.map((entry) => [entry.version, entry.operation, entry.risk, entry.reserved]),
    [
      [ACCESS_RISK_VERSION, "read", "low", false],
      [ACCESS_RISK_VERSION, "propose-edit", "medium", false],
      [ACCESS_RISK_VERSION, "execute", "high", true],
      [ACCESS_RISK_VERSION, "propose-publish", "high", true],
    ],
  );
  const decision = decideOperation(defaultAccessPolicy(), { task: "task-a", snapshot: "snapshot-a", operation: "read" });
  assert.equal(decision.risk, "low");
});

test("an expiring or revoked approval never resumes a session", () => {
  const policy = parsed({
    version: 1,
    capabilities: { write: true },
    write: { paths: ["docs/**"], scope: { files: ["docs/**"] } },
    approvals: { write: true },
  });
  const request = {
    capability: "write" as const,
    task: "task-a",
    snapshot: "snapshot-a",
    path: "docs/guide.md",
    scope: { pages: [], blocks: [], collections: [], files: ["docs/guide.md"] },
  };
  const grant = {
    id: "grant-1",
    capability: "write" as const,
    principal: "person-1",
    decision: "approved" as const,
    reason: "Approved for the guide.",
    snapshot: "snapshot-a",
    policy: accessPolicyFingerprint(policy),
    files: ["docs/guide.md"],
    expiresAt: "2026-01-02T00:00:00Z",
  };
  assert.equal(decideAccess(policy, { ...request, approvals: [grant], now: "2026-01-01T00:00:00Z" }).allowed, true);
  assert.equal(decideAccess(policy, { ...request, approvals: [grant], now: "2026-01-02T00:00:00Z" }).rule, "approval.expired");
  assert.equal(decideAccess(policy, { ...request, approvals: [grant] }).rule, "approval.time");
  const revoked = { ...grant, revokedAt: "2026-01-01T12:00:00Z" };
  assert.equal(decideAccess(policy, { ...request, approvals: [revoked], now: "2026-01-01T00:00:00Z" }).rule, "approval.revoked");
});

test("traversal and encoded paths are refused without echoing the resource", () => {
  const policy = parsed({
    version: 1,
    capabilities: { write: true },
    write: { paths: ["docs/**"], scope: { files: ["docs/**"] } },
    approvals: { write: false },
  });
  for (const path of ["docs/../secret.md", "docs/%2e%2e/secret.md", "docs%2f..%2fsecret.md", "/etc/passwd", "docs\\secret.md"]) {
    const decision = decideAccess(policy, {
      capability: "write",
      task: "task-a",
      snapshot: "snapshot-a",
      path,
      scope: { pages: [], blocks: [], collections: [], files: [path] },
    });
    assert.equal(decision.allowed, false, path);
    assert.equal(decision.reason.includes("secret"), false, path);
  }
  const read = parsed({ version: 1, read: { pages: ["docs/**"] } });
  const denied = decideAccess(read, {
    capability: "read",
    task: "task-a",
    snapshot: "snapshot-a",
    resource: { kind: "page", id: "private/secret.md" },
  });
  assert.equal(denied.allowed, false);
  assert.equal(denied.rule, "read.pages");
  assert.equal(denied.reason.includes("secret"), false);
});

test("a runner receives only the arguments its grant names", () => {
  const policy = parsed({
    version: 1,
    capabilities: { execute: true },
    check: { runners: [{ name: "links", inputs: ["site"], resources: ["pages"], arguments: ["--strict"] }] },
    approvals: { execute: false },
  });
  const request = { capability: "execute" as const, task: "task-a", snapshot: "snapshot-a", runner: "links", inputs: ["site"], resources: ["pages"] };
  assert.equal(decideAccess(policy, { ...request, arguments: ["--strict"] }).allowed, true);
  const denied = decideAccess(policy, { ...request, arguments: ["--exec"] });
  assert.equal(denied.allowed, false);
  assert.equal(denied.rule, "execute.arguments");
  assert.equal(decideAccess(policy, { ...request, arguments: ["--strict", "--exec"] }).allowed, false);
  const noGrant = parsed({
    version: 1,
    capabilities: { execute: true },
    check: { runners: [{ name: "links", inputs: ["site"], resources: ["pages"] }] },
    approvals: { execute: false },
  });
  assert.equal(decideAccess(noGrant, { ...request, arguments: ["--strict"] }).rule, "execute.arguments");
});

test("classification filters reads and omits denied fields", () => {
  const policy = parsed({ version: 1, read: { classifications: ["public", "internal"] } });
  for (const classification of ["public", "internal"] as const) {
    assert.equal(decideAccess(policy, { ...request, capability: "read", resource: { kind: "page", id: "guide.md", classification } }).allowed, true);
  }
  for (const classification of ["restricted", "secret"] as const) {
    const decision = decideAccess(policy, { ...request, capability: "read", resource: { kind: "page", id: "guide.md", classification } });
    assert.equal(decision.allowed, false);
    assert.equal(decision.rule, "read.classification");
  }
  const omitted = omitClassifiedFields(policy, {
    title: { classification: "public", value: "Guide" },
    statement: { classification: "secret", value: "s3cr3t" },
  });
  assert.deepEqual(Object.keys(omitted), ["title"]);
  assert.equal(JSON.stringify(omitted).includes("s3cr3t"), false);
  const unknown = parseAccessPolicy({ version: 1, read: { classifications: ["classified"] } });
  assert.ok(unknown.problems.some((problem) => problem.path === "/read/classifications/0"));
});

test("an approval is bound to its actor, action, resource, and snapshot", () => {
  const policy = parsed({
    version: 1,
    capabilities: { write: true },
    write: { paths: ["docs/**"], scope: { files: ["docs/**"] } },
    approvals: { write: true },
  });
  const request = {
    operation: "propose-edit" as const,
    task: "task-a",
    snapshot: "snapshot-a",
    actor: { agent: "agent-a", client: "cli/1.0", credential: "key-a" },
    path: "docs/guide.md",
    scope: { pages: [], blocks: [], collections: [], files: ["docs/guide.md"] },
  };
  const grant = {
    id: "grant-1",
    capability: "write" as const,
    principal: "person-1",
    decision: "approved" as const,
    reason: "Approved for the guide.",
    snapshot: "snapshot-a",
    policy: accessPolicyFingerprint(policy),
    files: ["docs/guide.md"],
    actor: "agent-a",
    action: "propose-edit" as const,
    resource: "docs/guide.md",
  };
  assert.equal(decideOperation(policy, { ...request, approvals: [] }).rule, "approval.required");
  assert.equal(decideOperation(policy, { ...request, approvals: [grant] }).approval, "grant-1");
  assert.equal(decideOperation(policy, { ...request, approvals: [{ ...grant, action: "propose-publish" }] }).rule, "approval.scope");
  assert.equal(decideOperation(policy, { ...request, approvals: [{ ...grant, resource: "docs/other.md" }] }).rule, "approval.scope");
  assert.equal(decideOperation(policy, { ...request, snapshot: "snapshot-b", approvals: [grant] }).rule, "approval.stale");
});

test("a denial is machine-readable and names no restricted resource", () => {
  const policy = parsed({ version: 1, read: { pages: ["docs/**"] } });
  const request = {
    capability: "read" as const,
    task: "task-a",
    snapshot: "snapshot-a",
    resource: { kind: "page" as const, id: "private/secret-plan.md" },
  };
  const decision = decideAccess(policy, request);
  const denial = denialOf(policy, request, decision);
  assert.equal(denial?.code, "read.pages");
  assert.equal(denial?.scope, "read");
  assert.equal(denial?.policy, accessPolicyFingerprint(policy));
  assert.ok((denial?.action ?? "").length > 0);
  assert.equal(JSON.stringify(denial).includes("secret"), false);
  assert.equal(denialOf(policy, request, { ...decision, allowed: true }), undefined);
});

test("a session lock pins the policy and replays the same outcome", () => {
  const policy = parsed({ version: 1, read: { pages: ["docs/**"] } });
  const identity = { agent: "agent-a", client: "cli/1.0", credential: "key-a" };
  const session = startAgentSession(identity, "Summarize the guide.", policy);
  assert.deepEqual(session.policyLock, policyLockOf(policy));
  assert.equal(sessionMatchesPolicy(session, policy), true);
  const read = { ...request, capability: "read" as const, resource: { kind: "page" as const, id: "docs/guide.md" } };
  const first = decideLocked(policy, session.policyLock!, read);
  assert.equal(first.allowed, true);
  assert.deepEqual(decideLocked(policy, session.policyLock!, read), first);
  const other = parsed({ version: 1, read: { pages: ["other/**"] } });
  assert.equal(sessionMatchesPolicy(session, other), false);
  assert.equal(decideLocked(other, session.policyLock!, read).rule, "policy.lock");
});
