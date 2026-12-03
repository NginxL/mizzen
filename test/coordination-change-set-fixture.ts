import assert from "node:assert/strict";
import type { ChangeSetManifest } from "../src/contracts/change-set.ts";
import { parseChangeSet } from "../src/coordination/change-set.ts";
import { stageChangeSetProposals } from "../src/edits/change-proposal.ts";

/** The raw manifest every cross-repository test starts from: product <- sdk <- docs. */
export function manifestInput(): Record<string, unknown> {
  return {
    version: 1,
    goal: "Change greet to return a Greeting object across the product, SDK, and docs",
    repositories: [
      repository("product", "Product API", "packages/product", "1".repeat(40), "a".repeat(64), "product-1"),
      repository("sdk", "JavaScript SDK", "packages/sdk", "2".repeat(40), "b".repeat(64), "sdk-1"),
      repository("docs", "Documentation", "packages/docs", "3".repeat(40), "c".repeat(64), "docs-1"),
    ],
    changes: [
      change("product", "Return a Greeting object from greet", [], [
        file("src/greet.ts", "export function greet(name: string): string {\n  return name;\n}\n", "export interface Greeting {\n  name: string;\n}\n\nexport function greet(name: string): Greeting {\n  return { name };\n}\n"),
      ], ["product.build"], ["product-api"]),
      change("sdk", "Consume the Greeting object in the SDK", ["product"], [
        file("src/client.ts", "export const hello = (name: string) => greet(name);\n", "export const hello = (name: string) => greet(name).name;\n"),
      ], ["sdk.build"], ["sdk-api", "product-api"]),
      change("docs", "Document the Greeting return type", ["sdk"], [
        file("docs/greet.md", "# Greet\n\n`Greet` returns a string.\n", "# Greet\n\n`Greet` returns a `Greeting` object.\n"),
      ], ["docs.links"], ["product-api", "sdk-api", "customer-sample"]),
    ],
    evidence: [
      { id: "product-api", repository: "product", path: "src/greet.ts", classification: "public" },
      { id: "sdk-api", repository: "sdk", path: "src/client.ts", classification: "public" },
      { id: "customer-sample", repository: "product", path: "fixtures/customer.json", classification: "restricted" },
    ],
    policy: { clearance: "internal", approval: "host" },
    acceptance: [
      { id: "api", statement: "The product API returns a Greeting.", check: "product.build" },
      { id: "sdk", statement: "The SDK builds against it.", check: "sdk.build" },
      { id: "docs", statement: "The docs link check passes.", check: "docs.links" },
    ],
  };
}

/** The parsed fixture, asserted valid. */
export function fixtureChangeSet(): ChangeSetManifest {
  const result = parseChangeSet(manifestInput());
  assert.deepEqual(result.problems, []);
  assert.ok(result.changeSet);
  return result.changeSet;
}

/** The three ready proposals of the fixture. */
export function fixtureProposals() {
  const result = stageChangeSetProposals(fixtureChangeSet());
  assert.deepEqual(result.problems, []);
  assert.ok(result.proposals.every((proposal) => proposal.status === "ready"));
  return result.proposals;
}

/** A deep copy of any JSON value, so a test can change one field without touching another test. */
export function copy<T>(value: T): T {
  return structuredClone(value);
}

/** The manifest's change for one repository. */
export function changeOf(changeSet: ChangeSetManifest, repository: string): ChangeSetManifest["changes"][number] {
  const change = changeSet.changes.find((row) => row.repository === repository);
  assert.ok(change);
  return change;
}

/** One repository row. */
function repository(id: string, name: string, path: string, commit: string, build: string, snapshot: string) {
  return { identity: { id, commit, build }, name, path, snapshot, classification: "public" as const };
}

/** One change row. */
function change(
  repository: string,
  title: string,
  dependsOn: readonly string[],
  patches: readonly { file: string; before: string; after: string }[],
  checks: readonly string[],
  evidence: readonly string[],
) {
  return {
    repository,
    title,
    scope: patches.map((patch) => patch.file),
    dependsOn,
    patches,
    checks: checks.map((id) => ({ id, status: "passed" as const })),
    evidence,
    diff: `--- a/${patches[0]!.file}\n+++ b/${patches[0]!.file}\n`,
  };
}

/** One patch row. */
function file(file: string, before: string, after: string) {
  return { file, before, after };
}
