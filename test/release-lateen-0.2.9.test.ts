/**
 * The published-theme evidence record: the guide must name the published Lateen version the release was checked with,
 * every renderer area it claims is present in the contract surface, and the release workflow must keep the
 * published-theme harness rather than only a local checkout.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { THEME_CONTRACT_MAJOR, THEME_CONTRACT_MINOR } from "../src/contracts/index.ts";

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const notes = read("docs/release-lateen-0.2.9.md");
const contracts = read("src/contracts/index.ts");
const workflow = read(".github/workflows/release.yml");

test("the evidence names the published Lateen version and the compatibility run that produced it", () => {
  assert.match(notes, /@velella\/lateen@0\.2\.8/);
  assert.match(notes, /@velella\/mizzen@0\.2\.8/);
  assert.match(notes, /scripts\/release-compat\.ts --theme @velella\/lateen@0\.2\.8/);
  for (const check of ["canonical", "base path", "Mermaid", "redirect"]) {
    assert.ok(notes.includes(check), `the evidence does not name the ${check} check`);
  }
});

test("the theme contract keeps major 1 and the documented minor, and every claimed renderer area is exported", () => {
  assert.equal(THEME_CONTRACT_MAJOR, 1);
  assert.ok(THEME_CONTRACT_MINOR >= 8);
  assert.ok(notes.includes("minor `8`"), "the 0.2.9 report records the contract minor it verified");
  for (const type of ["ThemeSocial", "SiteAccess", "PlaygroundView", "DeployManifest", "OfflineExportManifest"]) {
    assert.match(contracts, new RegExp(`\\b${type}\\b`), `the contracts entry does not export ${type}`);
  }
});

test("the release workflow still builds the candidate with the published theme tarball", () => {
  assert.match(workflow, /scripts\/release-compat\.ts/);
  assert.match(workflow, /--theme "\$RUNNER_TEMP"\/theme\/velella-lateen-\*\.tgz/);
  assert.match(workflow, /--baseline @velella\/mizzen@0\.2\.8/);
});
