import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessPolicy } from "../src/contracts/permissions.ts";
import {
  ACCESS_OPERATIONS,
  accessPolicyFingerprint,
  agentSessionId,
  decideOperation,
  defaultAccessPolicy,
  operationCapability,
  parseAccessPolicy,
  parseAgentIdentity,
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
