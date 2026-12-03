import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessPolicy } from "../../src/contracts/permissions.ts";
import { denialOf } from "../../src/permissions/denial.ts";
import { decideOperation } from "../../src/permissions/operation.ts";
import { accessPolicyFingerprint, parseAccessPolicy } from "../../src/permissions/policy.ts";

function policy(value: Record<string, unknown>): AccessPolicy {
  const result = parseAccessPolicy({ version: 1, ...value });
  assert.equal(result.problems.length, 0, JSON.stringify(result.problems));
  assert.ok(result.policy !== undefined);
  return result.policy;
}

const base = { task: "task-a", snapshot: "snapshot-a" } as const;

test("a denial names a stable code, the policy, the needed scope, and a safe action", () => {
  const reader = policy({ capabilities: { read: true } });
  const request = { ...base, capability: "publish" as const, operation: "propose-publish" as const };
  const decision = decideOperation(reader, request);
  const denial = denialOf(reader, request, decision);
  assert.ok(denial !== undefined);
  assert.equal(denial.code, "capability.publish");
  assert.equal(denial.scope, "publish");
  assert.equal(denial.operation, "propose-publish");
  assert.equal(denial.policy, accessPolicyFingerprint(reader));
  assert.equal(denial.action.includes("publish"), true);
});

test("a denial never repeats a restricted path, field, or value", () => {
  const editor = policy({
    capabilities: { read: true, write: true },
    read: { pages: ["docs/**"], classifications: ["public"] },
    write: { paths: ["docs/**"], scope: { files: ["docs/**"] } },
    approvals: { write: true },
  });
  const write = {
    ...base,
    capability: "write" as const,
    operation: "propose-edit" as const,
    path: "private/secret-plan.md",
    scope: { pages: [], blocks: [], collections: [], files: ["private/secret-plan.md"] },
  };
  const writeDenial = denialOf(editor, write, decideOperation(editor, write));
  assert.ok(writeDenial !== undefined);
  assert.equal(writeDenial.scope, "write");
  assert.equal(JSON.stringify(writeDenial).includes("secret"), false);

  const read = {
    ...base,
    capability: "read" as const,
    operation: "read" as const,
    resource: { kind: "field" as const, id: "statement", collection: "notes", field: "statement", classification: "secret" as const },
  };
  const readDenial = denialOf(editor, read, decideOperation(editor, read));
  assert.ok(readDenial !== undefined);
  assert.equal(readDenial.code, "read.classification");
  assert.equal(JSON.stringify(readDenial).includes("statement"), false);
  assert.equal(JSON.stringify(readDenial).includes("notes"), false);
});
