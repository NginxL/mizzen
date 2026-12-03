// acc-029-workflow-packs-2: a reviewed lock pins the pack digest and every origin, so a changed input or origin fails verification until the lock is rebuilt.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { WorkflowPackLock, WorkflowPackManifest } from "../../src/contracts/task.ts";
import { buildWorkflowPackLock, parseWorkflowPackLock, verifyWorkflowPackLock } from "../../src/packs/workflow-lock.ts";
import { parseWorkflowPackManifest } from "../../src/packs/workflow.ts";

const manifestText = readFileSync(new URL("../fixtures/workflow-packs/manifest.json", import.meta.url), "utf8");
const lockText = readFileSync(new URL("../fixtures/workflow-packs/manifest.lock.json", import.meta.url), "utf8");

/** The parsed manifest fixture. */
function manifest(): WorkflowPackManifest {
  const parsed = parseWorkflowPackManifest(JSON.parse(manifestText));
  assert.equal(parsed.manifest === undefined, false);
  return parsed.manifest!;
}

/** A mutable copy of the committed lock. */
function lock(): any {
  return JSON.parse(lockText);
}

/** The pointers and codes a lock-and-manifest pair produces. */
function problems(manifestValue: WorkflowPackManifest, lockValue: any): string[] {
  return verifyWorkflowPackLock(manifestValue, lockValue).map((problem) => `${problem.code} ${problem.path}`);
}

test("the committed lock is the one the fixture manifest derives", () => {
  const committed = JSON.parse(lockText) as WorkflowPackLock;
  assert.deepEqual(parseWorkflowPackLock(committed).problems, []);
  assert.deepEqual(committed, buildWorkflowPackLock(manifest()));
  assert.deepEqual(problems(manifest(), committed), []);
  assert.equal(committed.pack.id, "install-guide");
  assert.equal(committed.pack.version, "1.0.0");
  assert.deepEqual(committed.origins.map((origin) => origin.ref), ["docs/install.md"]);
});

test("a changed input fails verification until the lock is rebuilt", () => {
  const changed = JSON.parse(manifestText) as Record<string, any>;
  changed.inputs[1].default = "next";
  const parsed = parseWorkflowPackManifest(changed).manifest;
  assert.ok(parsed);
  assert.deepEqual(problems(parsed, JSON.parse(lockText)), ["workflow.lock-digest /pack/digest"]);
  assert.deepEqual(problems(parsed, buildWorkflowPackLock(parsed)), []);
});

test("a changed origin fails verification with the origin's location", () => {
  const tampered = lock();
  tampered.origins[0].digest = "f".repeat(64);
  assert.deepEqual(problems(manifest(), tampered), ["workflow.lock-origin /origins/0/digest"]);
  assert.deepEqual(buildWorkflowPackLock(manifest()).origins[0]?.digest, manifest().sources?.[0]?.digest);

  const missing = lock();
  missing.origins = [];
  assert.deepEqual(problems(manifest(), missing), ["workflow.lock-origin-missing /origins"]);

  const extra = lock();
  extra.origins.push({ ref: "docs/old.md", digest: "a".repeat(64) });
  assert.deepEqual(problems(manifest(), extra), ["workflow.lock-origin-extra /origins/1/ref"]);
});

test("a lock for another pack, version, or shape is refused with its location", () => {
  const other = lock();
  other.pack.id = "docs-migration";
  other.pack.version = "2.0.0";
  assert.deepEqual(problems(manifest(), other), [
    "workflow.lock-identity /pack/id",
    "workflow.lock-identity /pack/version",
  ]);

  assert.deepEqual(
    parseWorkflowPackLock({ version: 2, pack: { id: "x", version: "1.0.0", digest: "nope" }, origins: [] }).problems.map(
      (problem) => `${problem.code} ${problem.path}`,
    ),
    ["workflow.lock-version /version", "workflow.lock-digest /pack/digest"],
  );
  assert.deepEqual(
    parseWorkflowPackLock([]).problems.map((problem) => problem.code),
    ["workflow.lock-shape"],
  );
});
