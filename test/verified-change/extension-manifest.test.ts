// acc-030-extension-manifest: the compiled package discovers the checked-in valid extension as ready, refuses an
// excess permission and a mismatched digest before execution, refuses traversal and absolute entries, and returns
// the same bytes when the configured paths are listed in another order. The package is compiled into a temporary
// folder, so this exercises what a consumer installs, not the test sources.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Contracts from "../../src/contracts/index.ts";
import type * as ExtensionsModule from "../../src/plugins/extensions.ts";
import type { ExtensionDiscovery, ExtensionGrant } from "../../src/contracts/plugin.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/extension-manifest/", import.meta.url));

interface Expected extends ExtensionDiscovery {
  readonly paths: readonly string[];
}

let compiled: string;
let module: typeof ExtensionsModule;
let contracts: typeof Contracts;

/** Reads one checked-in fixture as decoded JSON. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as T;
}

/** Discovers the configured paths of the checked-in fixture with the checked-in grant. */
async function discover(paths: readonly string[]): Promise<ExtensionDiscovery> {
  const result = await module.discoverExtensions({ root: FIXTURE, paths, grant: fixture<ExtensionGrant>("grant.json") });
  assert.equal(result.version, 1);
  return result;
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "extension-manifest-package-"));
  execFileSync(
    process.execPath,
    [
      join(PACKAGE, "node_modules", "typescript", "bin", "tsc"),
      "-p",
      join(PACKAGE, "tsconfig.build.json"),
      "--outDir",
      join(compiled, "dist"),
    ],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  module = (await import(pathToFileURL(join(compiled, "dist", "plugins", "extensions.js")).href)) as typeof ExtensionsModule;
  contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("#1626 the installed package discovers the valid fixture and reports it ready", async () => {
  assert.equal(contracts.EXTENSION_MANIFEST_VERSION, 1);
  const result = await discover(["extensions/valid"]);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.extensions, [
    {
      version: 1,
      status: "ready",
      name: "sample-extension",
      path: "extensions/valid/mizzen.extension.json",
      entry: "index.mjs",
      capabilities: ["markdown"],
      permissions: ["read"],
      integrity: {
        algorithm: "sha256",
        digest: "151c2f3037bf884f869822a7d1b40f571516198b1ae1a0212bb15d56d616c0ca",
      },
      problems: [],
    },
  ]);
});

test("#1626 the installed package refuses excess permissions and a mismatched digest before execution", async () => {
  const result = await discover(["extensions/excess", "extensions/mismatch"]);
  assert.equal(result.status, "refused");
  const byName = new Map(result.extensions.map((entry) => [entry.name, entry]));
  assert.equal(byName.get("excess-extension")?.status, "refused");
  assert.deepEqual(byName.get("excess-extension")?.problems.map((problem) => problem.code), ["extension.permission"]);
  assert.deepEqual(byName.get("excess-extension")?.problems.map((problem) => problem.path), ["/permissions/1"]);
  assert.equal(byName.get("mismatch-extension")?.status, "refused");
  assert.deepEqual(byName.get("mismatch-extension")?.problems.map((problem) => problem.code), ["extension.integrity-mismatch"]);
  assert.deepEqual(byName.get("mismatch-extension")?.problems.map((problem) => problem.path), ["/integrity/digest"]);
  for (const entry of result.extensions) assert.notEqual(entry.status, "ready", entry.name);
});

test("#1626 the installed package refuses path traversal and absolute entries", async () => {
  const result = await discover(["extensions/traversal", "extensions/absolute"]);
  assert.equal(result.status, "refused");
  assert.deepEqual(result.extensions.map((entry) => entry.entry), ["/tmp/extension.mjs", "../outside.mjs"]);
  for (const entry of result.extensions) {
    assert.equal(entry.status, "refused");
    assert.deepEqual(entry.problems.map((problem) => problem.code), ["extension.entry"]);
    assert.deepEqual(entry.problems.map((problem) => problem.path), ["/entry"]);
  }
});

test("#1626 the installed package returns the same result for the configured paths in either order", async () => {
  const expected = fixture<Expected>("expected.json");
  const { paths, ...want } = expected;
  assert.deepEqual(await discover(paths), want);
  assert.deepEqual(await discover([...paths].reverse()), want);
});
