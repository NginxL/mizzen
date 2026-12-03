import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessPolicy } from "../../src/contracts/permissions.ts";
import { decideAccess } from "../../src/permissions/evaluate.ts";
import { parseAccessPolicy } from "../../src/permissions/policy.ts";

function policy(value: Record<string, unknown>): AccessPolicy {
  const result = parseAccessPolicy({ version: 1, ...value });
  assert.equal(result.problems.length, 0, JSON.stringify(result.problems));
  assert.ok(result.policy !== undefined);
  return result.policy;
}

const write = policy({
  capabilities: { write: true },
  write: { paths: ["docs/**"], scope: { files: ["docs/**"] } },
  approvals: { write: false },
});

const base = { task: "task-a", snapshot: "snapshot-a" } as const;

test("paths outside the file and page scope are denied and keep the resource private", () => {
  for (const path of [
    "src/secret.md",
    "docs/../secret.md",
    "docs/%2e%2e/secret.md",
    "docs/%252e%252e/secret.md",
    "docs%2f..%2fsecret.md",
    "/etc/secret",
    "docs\\secret.md",
  ]) {
    const request = {
      ...base,
      capability: "write" as const,
      path,
      scope: { pages: [], blocks: [], collections: [], files: [path] },
    };
    const decision = decideAccess(write, request);
    assert.equal(decision.allowed, false, path);
    assert.equal(decision.reason.includes("secret"), false, path);
  }

  const read = policy({ read: { collections: ["notes"], fields: { notes: ["title"] } } });
  const denied = decideAccess(read, {
    ...base,
    capability: "read",
    resource: { kind: "field", id: "secret-field", collection: "notes", field: "secret-field" },
  });
  assert.equal(denied.allowed, false);
  assert.equal(denied.rule, "read.fields");
  assert.equal(denied.reason.includes("secret"), false);
});
