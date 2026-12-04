// acc-030-change-conformance: the package is compiled into a temporary folder, then the installed CLI runs the
// checked-in manifest from a clean project outside the repository in both formats. Every required id appears, a
// missing fixture, and an unknown check each fail the run instead of passing silently. No fixture content is copied.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Contracts from "../../src/contracts/index.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/change-conformance/", import.meta.url));

let installed: string;
let contracts: typeof Contracts;

/** Copies the checked-in cases into a fresh project outside the repository. */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), "change-conformance-project-"));
  cpSync(FIXTURE, join(root, "cases"), { recursive: true });
  return root;
}

/** Runs the installed bin without throwing on a non-zero exit. */
function run(args: readonly string[]): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(process.execPath, [join(installed, "bin", "mizzen.js"), ...args], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

before(async () => {
  installed = mkdtempSync(join(tmpdir(), "change-conformance-package-"));
  execFileSync(
    process.execPath,
    [
      join(PACKAGE, "node_modules", "typescript", "bin", "tsc"),
      "-p",
      join(PACKAGE, "tsconfig.build.json"),
      "--outDir",
      join(installed, "dist"),
    ],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(installed, "package.json"), '{"type":"module"}\n');
  cpSync(join(PACKAGE, "bin"), join(installed, "bin"), { recursive: true });
  symlinkSync(join(PACKAGE, "node_modules"), join(installed, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(installed, "schema"), "dir");
  contracts = (await import(pathToFileURL(join(installed, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => rmSync(installed, { recursive: true, force: true }));

test("#1613 the installed package exposes the conformance version", () => {
  assert.equal(contracts.CHANGE_CONFORMANCE_VERSION, 1);
});

test("#1613 the installed CLI passes the checked-in manifest as JSON from a clean project", () => {
  const root = project();
  try {
    const result = run(["conformance", join(root, "cases", "change-conformance.json"), "--format", "json"]);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.endsWith("\n"));
    const report = JSON.parse(result.stdout) as {
      readonly version: number;
      readonly passed: boolean;
      readonly cases: readonly { readonly id: string; readonly status: string; readonly codes: readonly string[] }[];
    };
    assert.equal(report.version, 1);
    assert.equal(report.passed, true);
    const expected = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as typeof report;
    assert.deepEqual(
      report.cases.map(({ id, status, codes }) => ({ id, status, codes })),
      expected.cases.map(({ id, status, codes }) => ({ id, status, codes })),
    );
    assert.deepEqual(report.cases.map((entry) => entry.id), [
      "invalid-envelope",
      "restricted-bundle",
      "tampered-envelope",
      "valid-envelope",
      "version-mismatch",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#1613 the installed CLI prints every required id as Markdown and copies no fixture content", () => {
  const root = project();
  try {
    const result = run(["conformance", join(root, "cases", "change-conformance.json")]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^# Change conformance\n/u);
    assert.match(result.stdout, /Result: pass/u);
    for (const id of ["invalid-envelope", "restricted-bundle", "tampered-envelope", "valid-envelope", "version-mismatch"]) {
      assert.ok(result.stdout.includes(`| ${id} |`), `${id} has a Markdown row`);
    }
    assert.equal(result.stdout.includes("<!doctype html>"), false, "restricted entry bytes stay out of the report");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#1613 a missing fixture fails the installed run", () => {
  const root = project();
  try {
    rmSync(join(root, "cases", "valid-envelope.json"));
    const result = run(["conformance", join(root, "cases", "change-conformance.json"), "--format", "json"]);
    assert.equal(result.status, 1);
    const report = JSON.parse(result.stdout) as { readonly passed: boolean; readonly cases: readonly { readonly id: string; readonly status: string; readonly problems: readonly { readonly code: string }[] }[] };
    assert.equal(report.passed, false);
    const missing = report.cases.find((entry) => entry.id === "valid-envelope")!;
    assert.equal(missing.status, "missing");
    assert.equal(missing.problems[0]?.code, "change-conformance.missing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#1613 a case this build cannot execute fails the installed run", () => {
  const root = project();
  try {
    const manifest = join(root, "unexecuted.json");
    writeFileSync(
      manifest,
      JSON.stringify({
        version: 1,
        cases: [{ id: "future-receipt", kind: "receipt", expectation: "valid", fixture: "cases/valid-envelope.json" }],
      }),
    );
    const result = run(["conformance", manifest, "--format", "json"]);
    assert.equal(result.status, 1);
    const report = JSON.parse(result.stdout) as { readonly cases: readonly { readonly status: string; readonly problems: readonly { readonly code: string }[] }[] };
    assert.equal(report.cases[0]?.status, "unexecuted");
    assert.equal(report.cases[0]?.problems[0]?.code, "change-conformance.unexecuted");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
