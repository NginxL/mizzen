import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessPolicy } from "../../src/contracts/permissions.ts";
import { decideAccess } from "../../src/permissions/evaluate.ts";
import { omitClassifiedFields } from "../../src/permissions/redact.ts";
import { parseAccessPolicy } from "../../src/permissions/policy.ts";

function policy(value: Record<string, unknown>): AccessPolicy {
  const result = parseAccessPolicy({ version: 1, ...value });
  assert.equal(result.problems.length, 0, JSON.stringify(result.problems));
  assert.ok(result.policy !== undefined);
  return result.policy;
}

const base = { task: "task-a", snapshot: "snapshot-a" } as const;

test("a restricted or secret field never reaches an unauthorized context or output", () => {
  const reader = policy({ read: { classifications: ["public", "internal"] } });
  const context = omitClassifiedFields(reader, {
    title: { classification: "public", value: "Guide" },
    note: { classification: "internal", value: "Staff note" },
    statement: { classification: "restricted", value: "restricted-value" },
    secret: { classification: "secret", value: "secret-value" },
  });
  assert.deepEqual(Object.keys(context), ["title", "note"]);
  const text = JSON.stringify(context);
  assert.equal(text.includes("restricted-value"), false);
  assert.equal(text.includes("secret-value"), false);

  for (const classification of ["restricted", "secret"] as const) {
    const decision = decideAccess(reader, {
      ...base,
      capability: "read",
      resource: { kind: "field", id: "statement", collection: "notes", field: "statement", classification },
    });
    assert.equal(decision.allowed, false);
    assert.equal(decision.rule, "read.classification");
    assert.equal(decision.reason.includes("statement"), false);
  }
});

test("a policy that names no classification reads public content only", () => {
  const reader = policy({});
  assert.equal(decideAccess(reader, { ...base, capability: "read", resource: { kind: "page", id: "guide.md" } }).allowed, true);
  assert.equal(
    decideAccess(reader, { ...base, capability: "read", resource: { kind: "page", id: "guide.md", classification: "internal" } }).rule,
    "read.classification",
  );
});
