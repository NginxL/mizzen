/**
 * `acc-030-source-identity-spec` on the compiled package: `tsc` builds the package into a temporary folder and the
 * case imports `source/identity.js` as a consumer of the artifact does, without the engine or the test sources. It
 * then resolves the checked-in fixture host, moves and renames the host without changing an identity, and asserts the
 * positioned diagnostics for a colliding namespace and an ambiguous path.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as SourceIdentityModule from "../../src/source/identity.ts";

const PACKAGE = fileURLToPath(new URL("../../", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/source-identity-spec", import.meta.url));

let compiled: string;
let module: typeof SourceIdentityModule;

/** The expected report for one fixture file, as checked in. */
function expected(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8"));
}

/** Resolves one fixture through the compiled module and returns the report it prints. */
function resolve(fixture: string): unknown {
  const input = JSON.parse(readFileSync(join(FIXTURE, fixture), "utf8"));
  return { version: module.SOURCE_IDENTITY_VERSION, ...module.resolveSourceIdentities(input) };
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "source-identity-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", compiled],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  module = (await import(pathToFileURL(join(compiled, "source", "identity.js")).href)) as typeof SourceIdentityModule;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("the compiled package resolves every identity kind at its expected span", () => {
  assert.deepEqual(resolve("host.json"), expected("expected.json"));
});

test("the compiled package keeps every identity when the host moves or its display name changes", () => {
  const host = resolve("host.json");
  assert.deepEqual(resolve("moved-host.json"), host);
  assert.deepEqual((host as { problems: unknown[] }).problems, []);
});

test("the compiled package reports a colliding namespace and an ambiguous path at their spans", () => {
  assert.deepEqual(resolve("collision.json"), expected("expected-collision.json"));
  assert.deepEqual(resolve("ambiguous.json"), expected("expected-ambiguous.json"));
});
