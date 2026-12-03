/**
 * The three-repository demo (#1835): a product API, its SDK, and its docs.
 *
 * The product changes `greet` to return an object, the SDK consumes the new type, and the docs describe it. The SDK
 * depends on the product and the docs on the SDK, so proposals verify in that order and their pull-request plans link
 * the same way. One cited evidence link is restricted and never reaches a context pack or a plan. The failure half of
 * the report changes one docs behavior check to `failed`: the docs row is failed and the whole set is unready, while
 * the product and SDK still verify.
 *
 * Everything is fixed, so the report is the same bytes on every machine and is kept as
 * `fixtures/coordination/cross-repo-three.json`.
 */
import type { ChangeSetManifest, ChangeSetRepository } from "../contracts/change-set.ts";
import { buildChangeSetContexts } from "../federation/repository-context.ts";
import { stageChangeSetProposals } from "../edits/change-proposal.ts";
import { orderChangeSet, parseChangeSet, planChangeSetPullRequests, verifyChangeSet } from "./change-set.ts";

/** The deterministic result of the three-repository run. */
export interface CrossRepoDemo {
  readonly version: 1;
  readonly goal: string;
  readonly order: readonly string[];
  readonly proposals: readonly {
    readonly repository: string;
    readonly id: string;
    readonly status: string;
    readonly files: readonly { readonly file: string; readonly beforeHash: string; readonly afterHash: string }[];
  }[];
  readonly contexts: readonly {
    readonly repository: string;
    readonly files: readonly string[];
    readonly evidence: readonly string[];
    readonly omitted: readonly string[];
  }[];
  readonly verification: {
    readonly ready: boolean;
    readonly entries: readonly { readonly repository: string; readonly state: string }[];
  };
  readonly plans: readonly {
    readonly repository: string;
    readonly title: string;
    readonly dependsOn: readonly string[];
    readonly status: string;
    readonly evidence: readonly string[];
    readonly withheld: readonly string[];
    readonly createExecuted: boolean;
    readonly mergeExecuted: boolean;  }[];
  readonly failure: {
    readonly repository: string;
    readonly check: string;
    readonly ready: boolean;
    readonly state: string;
    readonly reason: string;
  };
}

/** Runs the demo and returns its deterministic report. */
export function runCrossRepoDemo(): CrossRepoDemo {
  const changeSet = fixtureManifest();
  const proposals = stageChangeSetProposals(changeSet).proposals;
  const contexts = buildChangeSetContexts(changeSet);
  const verification = verifyChangeSet({ changeSet, proposals });
  const plans = planChangeSetPullRequests({ changeSet, verification });

  const failedDocs = withFailedDocsCheck(changeSet, "docs.links");
  const failedVerification = verifyChangeSet({ changeSet: failedDocs, proposals });
  const docs = failedVerification.entries.find((row) => row.repository === "docs")!;

  return {
    version: 1,
    goal: changeSet.goal,
    order: orderChangeSet(changeSet).order,
    proposals: proposals.map((proposal) => ({
      repository: proposal.repository.id,
      id: proposal.id,
      status: proposal.status,
      files: proposal.files.map((file) => ({ file: file.file, beforeHash: file.beforeHash, afterHash: file.afterHash })),
    })),
    contexts: contexts.contexts.map((context) => ({
      repository: context.repository,
      files: context.files,
      evidence: context.evidence.map((link) => link.id),
      omitted: context.omitted.map((link) => link.id),
    })),
    verification: {
      ready: verification.ready,
      entries: verification.entries.map((row) => ({ repository: row.repository, state: row.state })),
    },
    plans: plans.plans.map((plan) => ({
      repository: plan.repository,
      title: plan.title,
      dependsOn: plan.dependsOn,
      status: plan.status,
      evidence: plan.evidence.map((link) => link.id),
      withheld: plan.withheld,
      createExecuted: plan.create.executed,
      mergeExecuted: plan.merge.executed,
    })),
    failure: {
      repository: "docs",
      check: "docs.links",
      ready: failedVerification.ready,
      state: docs.state,
      reason: docs.reason,
    },
  };
}

/** The installed-package fixture: a product API, an SDK, and their docs. */
function fixtureManifest(): ChangeSetManifest {
  const result = parseChangeSet({
    version: 1,
    goal: "Change greet to return a Greeting object across the product, SDK, and docs",
    repositories: [
      repository("product", "Product API", "packages/product", "1".repeat(40), "a".repeat(64), "product-2026-12-01"),
      repository("sdk", "JavaScript SDK", "packages/sdk", "2".repeat(40), "b".repeat(64), "sdk-2026-12-01"),
      repository("docs", "Documentation", "packages/docs", "3".repeat(40), "c".repeat(64), "docs-2026-12-01"),
    ],
    changes: [
      change("product", "Return a Greeting object from greet", [], [
        file("src/greet.ts", "export function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n", "export interface Greeting {\n  name: string;\n}\n\nexport function greet(name: string): Greeting {\n  return { name };\n}\n"),
      ], ["product.behavior", "product.typecheck"], ["product-greeting-type"], "--- a/src/greet.ts\n+++ b/src/greet.ts\n@@\n-export function greet(name: string): string {\n-  return `Hello, ${name}`;\n+export interface Greeting {\n+  name: string;\n }\n+\n+export function greet(name: string): Greeting {\n+  return { name };\n }\n"),
      change("sdk", "Consume the Greeting object in the SDK", ["product"], [
        file("src/client.ts", "import { greet } from \"@fixture/product\";\n\nexport const hello = (name: string) => greet(name);\n", "import { greet } from \"@fixture/product\";\n\nexport const hello = (name: string) => greet(name).name;\n"),
      ], ["sdk.behavior", "sdk.build"], ["sdk-client", "product-greeting-type"], "--- a/src/client.ts\n+++ b/src/client.ts\n@@\n-export const hello = (name: string) => greet(name);\n+export const hello = (name: string) => greet(name).name;\n"),
      change("docs", "Document the Greeting return type", ["sdk"], [
        file("docs/greet.md", "# Greet\n\n`Greet` returns a string.\n", "# Greet\n\n`Greet` returns a `Greeting` object with a `name`.\n"),
      ], ["docs.links"], ["product-greeting-type", "sdk-client", "customer-sample"], "--- a/docs/greet.md\n+++ b/docs/greet.md\n@@\n-`Greet` returns a string.\n+`Greet` returns a `Greeting` object with a `name`.\n"),
    ],
    evidence: [
      { id: "product-greeting-type", repository: "product", path: "src/greet.ts", classification: "public" },
      { id: "sdk-client", repository: "sdk", path: "src/client.ts", classification: "public" },
      { id: "customer-sample", repository: "product", path: "fixtures/customer.json", classification: "restricted" },
    ],
    policy: { clearance: "internal", approval: "host" },
    acceptance: [
      { id: "api", statement: "The product API returns a Greeting.", check: "product.behavior" },
      { id: "sdk", statement: "The SDK builds and behaves against it.", check: "sdk.behavior" },
      { id: "docs", statement: "The docs link check passes.", check: "docs.links" },
    ],
  });
  if (result.changeSet === undefined) throw new Error(`the demo manifest is invalid: ${result.problems.map((problem) => problem.message).join(" ")}`);
  return result.changeSet;
}

/** A copy of the manifest whose named docs check failed. */
function withFailedDocsCheck(changeSet: ChangeSetManifest, check: string): ChangeSetManifest {
  return {
    ...changeSet,
    changes: changeSet.changes.map((change) =>
      change.repository === "docs"
        ? { ...change, checks: change.checks.map((row) => (row.id === check ? { ...row, status: "failed" as const } : row)) }
        : change,
    ),
  };
}

/** One repository row with fixed identity fields. */
function repository(id: string, name: string, path: string, commit: string, build: string, snapshot: string): ChangeSetRepository {
  return { identity: { id, commit, build }, name, path, snapshot, classification: "public" };
}

/** One change row. */
function change(
  repository: string,
  title: string,
  dependsOn: readonly string[],
  patches: ChangeSetManifest["changes"][number]["patches"],
  checks: readonly string[],
  evidence: readonly string[],
  diff: string,
): ChangeSetManifest["changes"][number] {
  return {
    repository,
    title,
    scope: patches.map((patch) => patch.file),
    dependsOn,
    patches,
    checks: checks.map((id) => ({ id, status: "passed" as const })),
    evidence,
    diff,
  };
}

/** One file patch. */
function file(file: string, before: string, after: string): ChangeSetManifest["changes"][number]["patches"][number] {
  return { file, before, after };
}
