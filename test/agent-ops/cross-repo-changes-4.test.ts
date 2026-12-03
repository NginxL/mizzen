// acc-029-cross-repo-changes-4: each repository gets a minimal pack, and unauthorized evidence never crosses the boundary.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildChangeSetContexts, classificationAllowed } from "../../src/federation/repository-context.ts";
import { copy, fixtureChangeSet } from "../coordination-change-set-fixture.ts";

test("each pack holds only its own scoped files and the evidence its change explicitly cites", () => {
  const { contexts } = buildChangeSetContexts(fixtureChangeSet());
  assert.deepEqual(contexts.map((context) => context.repository), ["docs", "product", "sdk"]);
  assert.deepEqual(contexts.find((context) => context.repository === "product")?.files, ["src/greet.ts"]);
  assert.deepEqual(contexts.find((context) => context.repository === "product")?.evidence.map((link) => link.id), ["product-api"]);
  assert.deepEqual(contexts.find((context) => context.repository === "docs")?.files, ["docs/greet.md"]);
  assert.deepEqual(
    contexts.find((context) => context.repository === "docs")?.evidence.map((link) => ({ id: link.id, repository: link.repository })),
    [
      { id: "product-api", repository: "product" },
      { id: "sdk-api", repository: "sdk" },
    ],
  );
});

test("restricted evidence is omitted by id and reason, and its path or content never reaches a pack", () => {
  const contexts = buildChangeSetContexts(fixtureChangeSet()).contexts;
  const docs = contexts.find((context) => context.repository === "docs")!;
  assert.deepEqual(docs.omitted.map((link) => link.id), ["customer-sample"]);
  assert.match(docs.omitted[0]!.reason, /clearance is internal/);
  const serialized = JSON.stringify(contexts);
  assert.equal(serialized.includes("fixtures/customer.json"), false);
});

test("clearance admits classifications in order, and a secret reader sees no omission", () => {
  assert.equal(classificationAllowed("internal", "public"), true);
  assert.equal(classificationAllowed("internal", "internal"), true);
  assert.equal(classificationAllowed("internal", "restricted"), false);
  assert.equal(classificationAllowed("public", "internal"), false);
  assert.equal(classificationAllowed("secret", "restricted"), true);

  const input = copy(fixtureChangeSet());
  const docs = input.changes.find((change) => change.repository === "docs")!;
  assert.ok(docs.evidence.includes("customer-sample"));
  const open = { ...input, policy: { ...input.policy, clearance: "secret" as const } };
  const docsContext = buildChangeSetContexts(open).contexts.find((context) => context.repository === "docs")!;
  assert.deepEqual(docsContext.omitted, []);
  assert.ok(docsContext.evidence.some((link) => link.id === "customer-sample" && link.path === "fixtures/customer.json"));
});
