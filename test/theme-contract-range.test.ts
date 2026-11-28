import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { THEME_CONTRACT_MAJOR, THEME_CONTRACT_MINOR } from "../src/contracts/version.ts";
import { loadRegistry } from "../src/render/registry.ts";

/** A one-layout theme whose manifest carries `contract` as written (`undefined` leaves the key out). */
function theme(contract: string | undefined): string {
  const root = mkdtempSync(join(tmpdir(), "theme-range-"));
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ type: "module", name: "range-theme" }),
    "src/index.ts": `export const theme = { name: "range", folders: ["layouts"]${contract === undefined ? "" : `, contract: ${contract}`} };\n`,
    "layouts/doc.ts": 'export default function doc() { return "doc"; }\n',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

async function ids(contract: string | undefined): Promise<{ ids: string[]; messages: string[]; help: string[] }> {
  const root = theme(contract);
  try {
    const registry = await loadRegistry(root);
    return {
      ids: registry.diagnostics.map((finding) => finding.id),
      messages: registry.diagnostics.map((finding) => finding.message),
      help: registry.diagnostics.map((finding) => finding.help ?? ""),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a theme that targets this major and a minor the engine has loads cleanly", async () => {
  const found = await ids(`{ major: ${THEME_CONTRACT_MAJOR}, minMinor: ${THEME_CONTRACT_MINOR} }`);
  assert.deepEqual(found.ids, []);
  assert.deepEqual((await ids(`{ major: ${THEME_CONTRACT_MAJOR}, minMinor: 0 }`)).ids, []);
  assert.deepEqual((await ids(`{ major: ${THEME_CONTRACT_MAJOR} }`)).ids, []);
});

test("a theme that needs a newer minor is theme.contract-unsupported, with both versions and the upgrade hint", async () => {
  const found = await ids(`{ major: ${THEME_CONTRACT_MAJOR}, minMinor: ${THEME_CONTRACT_MINOR + 1} }`);
  assert.deepEqual(found.ids, ["theme.contract-unsupported"]);
  assert.match(found.messages[0]!, new RegExp(`${THEME_CONTRACT_MAJOR}\\.${THEME_CONTRACT_MINOR + 1}`));
  assert.match(found.messages[0]!, new RegExp(`implements ${THEME_CONTRACT_MAJOR}\\.${THEME_CONTRACT_MINOR}`));
  assert.match(found.help[0]!, /Upgrade Mizzen/);
});

test("a theme for a different major is theme.contract-unsupported, whichever side is newer", async () => {
  const newer = await ids(`{ major: ${THEME_CONTRACT_MAJOR + 1} }`);
  assert.deepEqual(newer.ids, ["theme.contract-unsupported"]);
  assert.match(newer.messages[0]!, new RegExp(`${THEME_CONTRACT_MAJOR + 1}\\.0`));
  assert.match(newer.help[0]!, /Upgrade Mizzen/);
  const older = await ids("{ major: 0 }");
  assert.deepEqual(older.ids, ["theme.contract-unsupported"]);
  assert.match(older.help[0]!, /Upgrade the theme/);
});

test("a theme that declares nothing is not checked", async () => {
  assert.deepEqual((await ids(undefined)).ids, []);
});

test("a version written as a string is refused, never parsed", async () => {
  assert.deepEqual((await ids(`{ major: "${THEME_CONTRACT_MAJOR}" }`)).ids, ["registry.invalid-manifest"]);
  assert.deepEqual((await ids(`"${THEME_CONTRACT_MAJOR}.0"`)).ids, ["registry.invalid-manifest"]);
  assert.deepEqual((await ids(`{ major: ${THEME_CONTRACT_MAJOR}, minMinor: "0" }`)).ids, ["registry.invalid-manifest"]);
});

test("the registry reports the declared range", async () => {
  const root = theme(`{ major: ${THEME_CONTRACT_MAJOR}, minMinor: 0 }`);
  try {
    const registry = await loadRegistry(root);
    assert.deepEqual(registry.theme.contract, { major: THEME_CONTRACT_MAJOR, minMinor: 0 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
