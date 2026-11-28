/**
 * `acc-contract-version` on the packed tarball: a clean project installs what `npm pack` produces, imports the contract
 * numbers, and builds with a theme that declares `minMinor: 1`; the acceptance case itself then passes against the
 * installed binary.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { THEME_CONTRACT_MAJOR, THEME_CONTRACT_MINOR } from "../src/contracts/version.ts";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const TSC = join(PACKAGE, "node_modules", "typescript", "bin", "tsc");

let work: string;
let project: string;

before(() => {
  work = mkdtempSync(join(tmpdir(), "contract-acceptance-"));
  project = join(work, "project");
  mkdirSync(project);
  // Build the package in a scratch folder, so the tarball never touches the checkout's dist (other tests build it).
  const scratch = join(work, "package");
  mkdirSync(scratch);
  for (const entry of ["package.json", "bin", "schema", "skills", "CHANGELOG.md"]) cpSync(join(PACKAGE, entry), join(scratch, entry), { recursive: true });
  execFileSync(process.execPath, [TSC, "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(scratch, "dist")], { cwd: PACKAGE, stdio: "pipe" });
  const packed = join(work, "packed");
  mkdirSync(packed);
  execFileSync("npm", ["pack", "--silent", "--ignore-scripts", "--pack-destination", packed], { cwd: scratch, stdio: "pipe" });
  const tarball = join(packed, readdirSync(packed).find((name) => name.endsWith(".tgz"))!);
  writeFileSync(join(project, "package.json"), '{"private":true,"type":"module"}\n');
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--prefer-offline", tarball], { cwd: project, stdio: "pipe" });
});

after(() => {
  rmSync(work, { recursive: true, force: true });
});

test("the installed package exports the contract numbers", () => {
  const printed = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", 'import { THEME_CONTRACT_MAJOR as a, THEME_CONTRACT_MINOR as b } from "@velella/mizzen/contracts"; console.log(JSON.stringify([a, b]))'],
    { cwd: project, encoding: "utf8" },
  );
  assert.deepEqual(JSON.parse(printed), [THEME_CONTRACT_MAJOR, THEME_CONTRACT_MINOR]);
  assert.ok(THEME_CONTRACT_MINOR >= 1, "0.2.8 implements contract 1.1 or later");
});

test("the installed binary loads a theme that declares minMinor 1, and refuses one that needs more", () => {
  const site = join(work, "site");
  const themeRoot = join(work, "theme");
  const files: Record<string, string> = {
    [join(site, "mizzen.yml")]: "title: Contract\nlang: en\nurl: https://example.com\n",
    [join(site, "index.md")]: "---\ntitle: Contract\n---\n# Contract\n",
    [join(themeRoot, "package.json")]: '{"type":"module","name":"contract-theme"}\n',
    [join(themeRoot, "layouts/doc.ts")]: "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  }
  const bin = join(project, "node_modules", ".bin", "mizzen");
  const build = (contract: string): { status: number | null; text: string } => {
    mkdirSync(join(themeRoot, "src"), { recursive: true });
    writeFileSync(join(themeRoot, "src/index.ts"), `export const theme = { name: "contract", folders: ["layouts"], contract: ${contract} };\n`);
    const result = spawnSync(bin, ["build", site, "--out", join(work, "out"), "--theme", themeRoot], { cwd: work, encoding: "utf8" });
    return { status: result.status, text: `${result.stdout}${result.stderr}` };
  };

  const ok = build("{ major: 1, minMinor: 1 }");
  assert.equal(ok.status, 0, ok.text);
  const refused = build("{ major: 1, minMinor: 99 }");
  assert.notEqual(refused.status, 0);
  assert.match(refused.text, /theme\.contract-unsupported/);
});

test("the acceptance case passes against the installed binary", () => {
  const result = spawnSync(
    process.execPath,
    [join(PACKAGE, "scripts/acceptance.ts"), "--mizzen", join(project, "node_modules", ".bin", "mizzen"), "--case", "acc-contract-version"],
    { cwd: PACKAGE, encoding: "utf8" },
  );
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /`acc-contract-version` \| pass/);
});
