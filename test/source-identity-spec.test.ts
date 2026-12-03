/**
 * The Stable Source Identity contract, exercised on the checked-in fixture host. Every id is derived from the
 * namespace, repository, commit, path, symbol, block start, or record id, so moving or renaming the host changes no
 * identity; a colliding namespace or an ambiguous path is reported at the reference's own span.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { SourceIdentityInput, SourceIdentityReport } from "../src/contracts/source.ts";
import { resolveSourceIdentities, SOURCE_IDENTITY_VERSION } from "../src/source/identity.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/source-identity-spec", import.meta.url));

interface Expected extends SourceIdentityReport {
  readonly version: number;
}

/** Reads one fixture file as the input the resolver takes. */
function input(name: string): SourceIdentityInput {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as SourceIdentityInput;
}

/** Reads one expected report, with the format version the fixture was written against. */
function expected(name: string): Expected {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as Expected;
}

/** The report the fixture expects, including its version. */
function reportOf(name: string): Expected {
  return { version: SOURCE_IDENTITY_VERSION, ...resolveSourceIdentities(input(name)) };
}

test("every identity kind resolves, in id order, with the expected spans", () => {
  assert.deepEqual(reportOf("host.json"), expected("expected.json"));
});

test("moving the host or renaming the display changes no identity", () => {
  const host = reportOf("host.json");
  const moved = reportOf("moved-host.json");
  assert.deepEqual(moved, host);
  assert.deepEqual(moved.problems, []);
});

test("a namespace two repositories claim is rejected at the declaration and at the reference", () => {
  assert.deepEqual(reportOf("collision.json"), expected("expected-collision.json"));
});

test("a path two repositories claim is rejected at the reference's span", () => {
  assert.deepEqual(reportOf("ambiguous.json"), expected("expected-ambiguous.json"));
});

test("the same input in any order returns the same report", () => {
  const fixture = input("host.json");
  const normal = resolveSourceIdentities(fixture);
  const reversed = resolveSourceIdentities({
    repositories: [...fixture.repositories].reverse(),
    references: [...(fixture.references ?? [])].reverse(),
  });
  assert.deepEqual(reversed, normal);
});

test("a repository checked out inside another is the more specific match, and a file outside every root is unknown", () => {
  const position = { file: "docs/index.md", line: 1, column: 1, endLine: 1, endColumn: 5 };
  const outer = { namespace: "velella-sh-outer", id: "outer", commit: "aaaaaaaaaaaa", root: "/host", pos: position };
  const inner = { namespace: "velella-sh-inner", id: "inner", commit: "bbbbbbbbbbbb", root: "/host/inner", pos: position };
  const nested = resolveSourceIdentities({
    repositories: [outer, inner],
    references: [{ file: "/host/inner/docs/index.md", pos: position }],
  });
  assert.deepEqual(nested.problems, []);
  assert.deepEqual(nested.identities.map((identity) => identity.id), ["velella-sh-inner/inner@bbbbbbbbbbbb:docs/index.md"]);

  const unknown = resolveSourceIdentities({
    repositories: [outer],
    references: [{ file: "/elsewhere/docs/index.md", pos: position }],
  });
  assert.deepEqual(unknown.identities, []);
  assert.deepEqual(unknown.problems.map((problem) => problem.code), ["source.unknown-path"]);

  const trailing = resolveSourceIdentities({
    repositories: [{ ...outer, root: "/host/" }],
    references: [{ file: "/host/docs/index.md", pos: position }],
  });
  assert.deepEqual(trailing.problems, []);
  assert.deepEqual(trailing.identities.map((identity) => identity.id), ["velella-sh-outer/outer@aaaaaaaaaaaa:docs/index.md"]);
});

test("an invalid declaration and an invalid target are rejected with their reason", () => {
  const position = { file: "docs/index.md", line: 1, column: 1, endLine: 1, endColumn: 5 };
  const badRepo = resolveSourceIdentities({
    repositories: [{ namespace: "Not A Namespace", id: "mizzen", commit: "abc", root: "relative", pos: position }],
  });
  assert.deepEqual(badRepo.problems.map((problem) => problem.code), ["source.invalid-repository"]);
  assert.match(badRepo.problems[0]!.message, /namespace/);

  const badTarget = resolveSourceIdentities({
    repositories: [{ namespace: "velella-sh-mizzen", id: "mizzen", commit: "aaaaaaaaaaaa", root: "/host", pos: position }],
    references: [{ file: "/host/docs/index.md", pos: position, target: { kind: "symbol", path: "src/a.ts" } }],
  });
  assert.deepEqual(badTarget.identities, []);
  assert.equal(badTarget.problems[0]!.code, "source.invalid-reference");
  assert.match(badTarget.problems[0]!.message, /target\.symbol/);
});
