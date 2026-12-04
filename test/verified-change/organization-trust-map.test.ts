/**
 * `acc-030-organization-trust-map` on the compiled package: `tsc` builds the package into a temporary folder, the
 * checked-in fixture is copied to a clean project outside the repository, and the case imports
 * `federation/trust-map.js` and `contracts/index.js` from the artifact as a consumer does. The private and public
 * variants are compared byte for byte, restricted metadata stays out, a namespace collision is refused, and the
 * invalid fixture gives its positioned diagnostics.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Contracts from "../../src/contracts/index.ts";
import type { OrganizationTrustMapInput } from "../../src/contracts/organization-trust-map.ts";
import type * as TrustMapModule from "../../src/federation/trust-map.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/organization-trust-map", import.meta.url));

const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly {
    readonly id: string;
    readonly input: string;
    readonly variant?: "private" | "public";
    readonly report: boolean;
    readonly counts?: Record<string, number>;
    readonly hidden?: readonly string[];
    readonly codes?: readonly string[];
    readonly paths?: readonly string[];
    readonly pos?: { readonly file: string; readonly line: number; readonly column: number; readonly endLine: number; readonly endColumn: number };
  }[];
};

let compiled: string;
let project: string;
let trustMap: typeof TrustMapModule;
let contracts: typeof Contracts;

/** Reads one copied input from the clean project. */
function input(name: string): OrganizationTrustMapInput {
  return JSON.parse(readFileSync(join(project, name), "utf8")) as OrganizationTrustMapInput;
}

/** Reads one copied expected file from the clean project. */
function copied(name: string): string {
  return readFileSync(join(project, name), "utf8");
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "trust-map-package-"));
  project = mkdtempSync(join(tmpdir(), "trust-map-project-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  cpSync(FIXTURE, project, { recursive: true });
  trustMap = (await import(pathToFileURL(join(compiled, "dist", "federation", "trust-map.js")).href)) as typeof TrustMapModule;
  contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => {
  rmSync(compiled, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

test("#1668 the installed package exposes the organization trust map version", () => {
  assert.equal(contracts.ORGANIZATION_TRUST_MAP_VERSION, 1);
});

test("#1668 the installed package writes the checked-in private and public bytes", () => {
  const result = trustMap.createOrganizationTrustMap(input("input.json"));
  assert.deepEqual(result.problems, []);
  assert.equal(result.map?.variant, "private");
  assert.equal(result.publicMap?.variant, "public");
  assert.equal(trustMap.organizationTrustMapJson(result.map!), copied("map.json"));
  assert.equal(trustMap.organizationTrustMapJson(result.publicMap!), copied("public-map.json"));
  assert.equal(trustMap.organizationTrustMapHtml(result.map!), copied("map.html"));
  const privateCase = EXPECTED.cases.find((entry) => entry.id === "private-map")!;
  const publicCase = EXPECTED.cases.find((entry) => entry.id === "public-map")!;
  assert.deepEqual(result.map?.counts, privateCase.counts);
  assert.deepEqual(result.publicMap?.counts, publicCase.counts);
});

test("#1668 the installed package keeps restricted metadata out of the public variant", () => {
  const result = trustMap.createOrganizationTrustMap(input("input.json"));
  const json = trustMap.organizationTrustMapJson(result.publicMap!);
  const html = trustMap.organizationTrustMapHtml(result.publicMap!);
  for (const hidden of EXPECTED.cases.find((entry) => entry.id === "public-map")!.hidden ?? []) {
    assert.equal(json.includes(hidden), false, `public JSON hides ${hidden}`);
    assert.equal(html.includes(hidden), false, `public HTML hides ${hidden}`);
  }
  assert.deepEqual(result.publicMap?.repositories.flatMap((repository) => repository.entries.map((entry) => entry.id)), [
    "atlas/api-errors",
    "atlas/docs-home",
    "atlas/pricing",
  ]);
});

test("#1668 the installed package refuses a namespace collision and reports the invalid fixture", () => {
  const collision = structuredClone(input("input.json")) as unknown as { repositories: { namespace: string }[] };
  collision.repositories[0]!.namespace = collision.repositories[1]!.namespace;
  const refused = trustMap.createOrganizationTrustMap(collision as unknown as OrganizationTrustMapInput);
  assert.equal(refused.map, undefined);
  assert.deepEqual(refused.problems.map((problem) => `${problem.path} ${problem.code}`), [
    "/repositories/1/namespace organization-trust-map.duplicate-namespace",
  ]);
  const invalid = EXPECTED.cases.find((entry) => entry.id === "invalid-map")!;
  const result = trustMap.createOrganizationTrustMap(input(invalid.input));
  assert.equal(result.map, undefined);
  assert.equal(result.publicMap, undefined);
  assert.deepEqual(result.problems.map((problem) => problem.code), invalid.codes);
  assert.deepEqual(result.problems.map((problem) => problem.path), invalid.paths);
  assert.deepEqual(result.problems[0]?.pos, invalid.pos);
});

test("#1668 the installed package gives byte-identical output across two runs", () => {
  const first = trustMap.createOrganizationTrustMap(input("input.json"));
  const second = trustMap.createOrganizationTrustMap(input("input.json"));
  assert.equal(trustMap.organizationTrustMapJson(first.publicMap!), trustMap.organizationTrustMapJson(second.publicMap!));
  assert.equal(trustMap.organizationTrustMapHtml(first.map!), trustMap.organizationTrustMapHtml(second.map!));
});
