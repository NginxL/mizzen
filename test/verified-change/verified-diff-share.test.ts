// acc-030-verified-diff-share: the compiled package builds the checked-in report and page byte-for-byte from the
// fixture's actual snapshots, links each change to its source and receipt, keeps private paths out, and marks the
// change incomplete when its evidence is removed. The package is compiled into a temporary folder, so this exercises
// what a consumer installs; an absent or unexecuted case fails because this test would not pass.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as ShareModule from "../../src/diff/verified-share.ts";
import type { VerifiedDiffShareInput } from "../../src/contracts/verification.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/verified-diff-share/", import.meta.url));

let compiled: string;
let module: typeof ShareModule;

/** Reads one checked-in fixture. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** A deep copy so a case cannot change the shared fixture. */
function copy(input: VerifiedDiffShareInput): VerifiedDiffShareInput {
  return JSON.parse(JSON.stringify(input)) as VerifiedDiffShareInput;
}

before(() => {
  compiled = mkdtempSync(join(tmpdir(), "verified-diff-share-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("#1637 the installed package builds the pinned report and page, and follows each change to its source and receipt", async () => {
  module = (await import(pathToFileURL(join(compiled, "dist", "diff", "verified-share.js")).href)) as typeof ShareModule;
  const input = fixture<VerifiedDiffShareInput>("input.json");
  const expected = fixture<{ reportId: string; report: string; html: string; incomplete: { fixture: string; reportId: string; report: string; missing: readonly string[] } }>("expected.json");

  assert.equal(module.VERIFIED_DIFF_SHARE_VERSION, 1);
  const built = module.createVerifiedDiffShare(input);
  assert.deepEqual(built.problems, []);
  assert.ok(built.report !== undefined);
  assert.equal(built.report.id, expected.reportId);
  assert.equal(module.verifiedDiffShareJson(built.report), readFileSync(join(DIR, expected.report), "utf8"));
  assert.equal(module.verifiedDiffShareHtml(built.report), readFileSync(join(DIR, expected.html), "utf8"));

  const install = built.report.changes.find((change) => change.path === "docs/guide/install.md");
  assert.ok(install !== undefined);
  assert.deepEqual(install.source, { path: "docs/guide/install.md", span: { file: "docs/guide/install.md", line: 3, column: 1, endLine: 9, endColumn: 1 } });
  assert.deepEqual(install.evidence.map((entry) => entry.id), ["ev-install"]);
  assert.equal(install.receipts.length, 1);
  assert.match(module.verifiedDiffShareHtml(built.report), /href="docs\/guide\/install\.md#L3"/u);
  assert.match(module.verifiedDiffShareHtml(built.report), /href="#receipt-/u);

  const shuffled = copy(input) as unknown as VerifiedDiffShareInput & { receipts: unknown[]; links: unknown[]; public: string[] };
  shuffled.receipts = [...shuffled.receipts].reverse();
  shuffled.links = [...shuffled.links].reverse();
  shuffled.public = [...shuffled.public].reverse();
  assert.equal(module.verifiedDiffShareJson(module.createVerifiedDiffShare(shuffled).report!), module.verifiedDiffShareJson(built.report), "order never changes the bytes");
});

test("#1637 removing a change's evidence makes the installed report incomplete with the recorded diagnostic", async () => {
  if (module === undefined) module = (await import(pathToFileURL(join(compiled, "dist", "diff", "verified-share.js")).href)) as typeof ShareModule;
  const expected = fixture<{ incomplete: { fixture: string; reportId: string; report: string; missing: readonly string[] } }>("expected.json");
  const input = fixture<VerifiedDiffShareInput>(expected.incomplete.fixture);
  const built = module.createVerifiedDiffShare(input);
  assert.deepEqual(built.problems, []);
  assert.ok(built.report !== undefined);
  assert.equal(built.report.id, expected.incomplete.reportId);
  assert.equal(built.report.complete, false);
  const install = built.report.changes.find((change) => change.path === "docs/guide/install.md");
  assert.ok(install !== undefined);
  assert.equal(install.complete, false);
  assert.deepEqual(install.missing, expected.incomplete.missing);
  assert.equal(module.verifiedDiffShareJson(built.report), readFileSync(join(DIR, expected.incomplete.report), "utf8"));
  const text = module.verifiedDiffShareJson(built.report) + module.verifiedDiffShareHtml(built.report);
  assert.ok(!text.includes("docs/private/notes.md"), "a private page never reaches public output");
  assert.ok(!text.includes("/Users/"), "a local absolute path never reaches public output");
});

test("#1637 a refused input from the installed package names the value, not raw output", async () => {
  if (module === undefined) module = (await import(pathToFileURL(join(compiled, "dist", "diff", "verified-share.js")).href)) as typeof ShareModule;
  const input = copy(fixture<VerifiedDiffShareInput>("input.json")) as unknown as VerifiedDiffShareInput & { base: Record<string, string> };
  input.base["docs/guide/install.md"] = "changed\n";
  const result = module.createVerifiedDiffShare(input);
  assert.equal(result.report, undefined);
  assert.deepEqual(result.problems.map(({ path, code }) => ({ path, code })), [
    { path: "/base/docs/guide/install.md", code: "verified-diff-share.snapshot-hash" },
  ]);
  assert.ok((result.problems[0] as { message: string }).message.length > 0);
});
