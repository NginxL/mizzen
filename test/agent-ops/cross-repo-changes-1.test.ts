// acc-029-cross-repo-changes-1: an ambiguous repository or a missing snapshot is refused before work starts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseChangeSet } from "../../src/coordination/change-set.ts";
import { copy, manifestInput } from "../coordination-change-set-fixture.ts";

test("a valid manifest carries the goal, repositories, snapshots, dependency edges, policy, and acceptance", () => {
  const result = parseChangeSet(manifestInput());
  assert.deepEqual(result.problems, []);
  const changeSet = result.changeSet!;
  assert.equal(changeSet.version, 1);
  assert.match(changeSet.goal, /Greeting/);
  assert.deepEqual(changeSet.repositories.map((row) => row.identity.id), ["product", "sdk", "docs"]);
  assert.deepEqual(changeSet.repositories.map((row) => row.snapshot), ["product-1", "sdk-1", "docs-1"]);
  assert.deepEqual(changeSet.changes.find((row) => row.repository === "docs")?.dependsOn, ["sdk"]);
  assert.deepEqual(changeSet.policy, { clearance: "internal", approval: "host" });
  assert.deepEqual(changeSet.acceptance.map((row) => row.id), ["api", "sdk", "docs"]);
});

test("a duplicate repository id is ambiguous and is refused at the colliding row", () => {
  const input = copy(manifestInput());
  (input.repositories as Record<string, unknown>[])[1]!.identity = { id: "product", commit: "2".repeat(40), build: "b".repeat(64) };
  const result = parseChangeSet(input);
  assert.equal(result.changeSet, undefined);
  const problem = result.problems.find((row) => row.code === "cross-repo.duplicate-repository");
  assert.ok(problem);
  assert.equal(problem.path, "/repositories/1/identity/id");
  assert.match(problem.message, /product/);
});

test("two repositories may share a display name and a folder, because only the id identifies them", () => {
  const input = copy(manifestInput());
  const repositories = input.repositories as Record<string, unknown>[];
  repositories[1]!.name = repositories[0]!.name;
  repositories[1]!.path = repositories[0]!.path;
  assert.deepEqual(parseChangeSet(input).problems, []);
});

test("a missing snapshot is refused before work starts, with the repository row that needs it", () => {
  const input = copy(manifestInput());
  delete (input.repositories as Record<string, unknown>[])[2]!.snapshot;
  const result = parseChangeSet(input);
  assert.equal(result.changeSet, undefined);
  const problem = result.problems.find((row) => row.code === "cross-repo.missing-snapshot");
  assert.equal(problem?.path, "/repositories/2/snapshot");
  assert.match(problem!.message, /snapshot/);
});

test("a repository without a change, an unknown repository, and a duplicate change are all refused", () => {
  const missing = copy(manifestInput());
  (missing.changes as unknown[]).pop();
  assert.ok(parseChangeSet(missing).problems.some((row) => row.code === "cross-repo.missing-change"));

  const unknown = copy(manifestInput());
  (unknown.changes as Record<string, unknown>[])[0]!.repository = "ghost";
  assert.ok(parseChangeSet(unknown).problems.some((row) => row.code === "cross-repo.unknown-repository"));

  const duplicate = copy(manifestInput());
  (duplicate.changes as Record<string, unknown>[])[1]!.repository = "product";
  assert.ok(parseChangeSet(duplicate).problems.some((row) => row.code === "cross-repo.duplicate-change"));
});

test("a manifest without acceptance criteria or with a policy that bypasses the host is refused", () => {
  const noAcceptance = copy(manifestInput());
  noAcceptance.acceptance = [];
  assert.ok(parseChangeSet(noAcceptance).problems.some((row) => row.code === "cross-repo.missing-acceptance"));

  const noHost = copy(manifestInput());
  (noHost.policy as Record<string, unknown>).approval = "self";
  const problem = parseChangeSet(noHost).problems.find((row) => row.code === "cross-repo.invalid-policy");
  assert.equal(problem?.path, "/policy/approval");
});

type Mutable = Record<string, any>;

/** The problems of a copy of the fixture after one test changes it. */
function problemsAfter(mutate: (input: Mutable) => void) {
  const input = copy(manifestInput()) as unknown as Mutable;
  mutate(input);
  return parseChangeSet(input).problems;
}

test("a manifest that is not an object, or misses the version, goal, lists, policy, or acceptance shape, is refused", () => {
  assert.equal(parseChangeSet(null).problems[0]?.path, "");
  for (const [mutate, path] of [
    [(input: Mutable) => { input.version = 2; }, "/version"],
    [(input: Mutable) => { input.goal = ""; }, "/goal"],
    [(input: Mutable) => { input.repositories = []; }, "/repositories"],
    [(input: Mutable) => { input.changes = []; }, "/changes"],
    [(input: Mutable) => { input.evidence = "nope"; }, "/evidence"],
    [(input: Mutable) => { input.policy = "nope"; }, "/policy"],
    [(input: Mutable) => { input.acceptance = "nope"; }, "/acceptance"],
  ] as const) {
    assert.ok(problemsAfter(mutate).some((problem) => problem.path === path), path);
  }
});

test("malformed repository and identity fields are reported at their own paths", () => {
  const problems = problemsAfter((input) => {
    input.repositories[0] = "not an object";
    input.repositories[1] = {
      identity: { id: "Bad", commit: "x", build: "y" },
      name: "",
      path: "/absolute",
      snapshot: "",
      classification: "top",
    };
  });
  assert.ok(problems.some((row) => row.path === "/repositories/0"));
  assert.ok(problems.some((row) => row.path === "/repositories/1/identity/id"));
  assert.ok(problems.some((row) => row.path === "/repositories/1/identity/commit"));
  assert.ok(problems.some((row) => row.path === "/repositories/1/identity/build"));
  assert.ok(problems.some((row) => row.path === "/repositories/1/name"));
  assert.ok(problems.some((row) => row.path === "/repositories/1/path"));
  assert.ok(problems.some((row) => row.path === "/repositories/1/classification"));
  assert.ok(problems.some((row) => row.path === "/repositories/1/snapshot"));

  const noIdentity = problemsAfter((input) => {
    delete input.repositories[0]!.identity;
  });
  assert.ok(noIdentity.some((row) => row.path === "/repositories/0/identity"));
});

test("malformed patches, changes, checks, evidence, and criteria are each reported", () => {
  const patchProblems = problemsAfter((input) => {
    input.changes[0]!.patches = [null, { file: "/absolute", before: 1, after: 2 }];
  });
  assert.ok(patchProblems.some((row) => row.path === "/changes/0/patches/0"));
  assert.ok(patchProblems.some((row) => row.path === "/changes/0/patches/1/file"));
  assert.ok(patchProblems.some((row) => row.path === "/changes/0/patches/1/before"));
  assert.ok(patchProblems.some((row) => row.path === "/changes/0/patches/1/after"));

  const changeProblems = problemsAfter((input) => {
    input.changes[0] = "not an object";
    input.changes[1] = {
      repository: "Bad",
      title: "",
      diff: 1,
      scope: ["/absolute", "../outside"],
      dependsOn: ["product", "product"],
      patches: [],
      checks: [],
      evidence: [""],
    };
  });
  assert.ok(changeProblems.some((row) => row.path === "/changes/0"));
  for (const path of ["/changes/1/repository", "/changes/1/title", "/changes/1/diff", "/changes/1/scope", "/changes/1/dependsOn", "/changes/1/patches", "/changes/1/evidence"]) {
    assert.ok(changeProblems.some((row) => row.path === path), path);
  }

  const checkProblems = problemsAfter((input) => {
    input.changes[0]!.checks = [null, { id: "a", status: "unknown" }, { id: "same", status: "passed" }, { id: "same", status: "passed" }];
  });
  assert.ok(checkProblems.some((row) => row.path === "/changes/0/checks/0"));
  assert.ok(checkProblems.some((row) => row.path === "/changes/0/checks/1"));
  assert.ok(checkProblems.some((row) => row.path === "/changes/0/checks/3/id"));
  const nonArrayChecks = problemsAfter((input) => {
    input.changes[0]!.checks = "nope";
  });
  assert.ok(nonArrayChecks.some((row) => row.path === "/changes/0/checks"));

  const evidenceProblems = problemsAfter((input) => {
    input.evidence = [null, { id: "", repository: "Bad", path: "/absolute", classification: "top" }];
  });
  assert.ok(evidenceProblems.some((row) => row.path === "/evidence/0"));
  for (const path of ["/evidence/1/id", "/evidence/1/repository", "/evidence/1/path", "/evidence/1/classification"]) {
    assert.ok(evidenceProblems.some((row) => row.path === path), path);
  }

  const acceptanceProblems = problemsAfter((input) => {
    input.acceptance = [
      null,
      { id: "one", statement: "x" },
      { id: "one", statement: "y" },
      { id: "two", statement: "z", check: "" },
      { id: "three", statement: "w", review: false },
    ];
  });
  assert.ok(acceptanceProblems.some((row) => row.path === "/acceptance/0"));
  assert.ok(acceptanceProblems.some((row) => row.path === "/acceptance/2/id"));
  assert.ok(acceptanceProblems.some((row) => row.path === "/acceptance/3/check"));
  assert.ok(acceptanceProblems.some((row) => row.path === "/acceptance/4/review"));
});

test("duplicate evidence, unknown dependencies, unknown evidence, unknown checks, and bad clearance are refused", () => {
  const problems = problemsAfter((input) => {
    input.evidence.push({ id: "product-api", repository: "product", path: "src/other.ts", classification: "public" });
    input.evidence.push({ id: "orphan", repository: "ghost", path: "src/orphan.ts", classification: "public" });
    input.changes[0]!.dependsOn = ["ghost"];
    input.changes[0]!.evidence = ["missing"];
    input.acceptance = [{ id: "bad", statement: "Uses an unknown check.", check: "missing.check" }];
    input.policy.clearance = "everything";
  });
  for (const code of [
    "cross-repo.duplicate-evidence",
    "cross-repo.unknown-repository",
    "cross-repo.unknown-dependency",
    "cross-repo.unknown-evidence",
    "cross-repo.unknown-check",
    "cross-repo.invalid-classification",
  ]) {
    assert.ok(problems.some((row) => row.code === code), code);
  }
});

