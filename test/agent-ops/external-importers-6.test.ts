// acc-029-external-importers-6: assets copy under stable digest names, their references resolve, and invalid or unauthorized assets get a diagnostic
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli/index.ts";

const FIXTURE = fileURLToPath(new URL("../../fixtures/external-importers/notion", import.meta.url));

interface Bundle {
  assets?: Array<{ path: string; permissions?: unknown }>;
}

/** Copies the Notion bundle into `parent` and returns its path and parsed manifest. */
function copyBundle(parent: string): { root: string; bundle: Bundle } {
  const root = join(parent, "bundle");
  cpSync(FIXTURE, root, { recursive: true });
  return { root, bundle: JSON.parse(readFileSync(join(root, "bundle.json"), "utf8")) as Bundle };
}

function capture() {
  const logs: string[] = [];
  return { logs, io: { log: (message: string) => logs.push(message), error: () => {} } };
}

test("a permitted asset copies under its digest name and the page reference follows", async () => {
  const parent = mkdtempSync(join(tmpdir(), "external-importers-6-"));
  try {
    const out = join(parent, "site");
    const logs: string[] = [];
    const status = await main(["import", "notion", FIXTURE, "--out", out], { log: (message) => logs.push(message), error: () => {} });
    assert.equal(status, 0);

    const hash = (JSON.parse(readFileSync(join(FIXTURE, "bundle.json"), "utf8")) as { hashes: Record<string, string> }).hashes["assets/diagram.svg"]!;
    const copied = `assets/${hash.slice(0, 16)}-diagram.svg`;
    assert.deepEqual(readFileSync(join(out, copied)), readFileSync(join(FIXTURE, "assets/diagram.svg")), "the asset is copied byte for byte");
    assert.match(readFileSync(join(out, "guide/intro.md"), "utf8"), new RegExp(`!\\[Diagram\\]\\(/${copied}\\)`));
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("an asset the source does not publish is refused with a diagnostic and no copy", async () => {
  const parent = mkdtempSync(join(tmpdir(), "external-importers-6-"));
  try {
    const { root, bundle } = copyBundle(parent);
    bundle.assets![0]!.permissions = { visibility: "private" };
    writeFileSync(join(root, "bundle.json"), JSON.stringify(bundle, null, 2) + "\n");
    const { logs, io } = capture();
    const status = await main(["import", "notion", root], io);
    assert.equal(status, 0);
    const report = logs.join("\n");
    assert.match(report, /import\.asset-restricted/);
    assert.match(report, /assets\/diagram\.svg/);
    assert.match(report, /not copied/);
    assert.match(report, /^5 files: 3 content, 1 config, 0 asset, 1 unsupported\.$/m);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a changed asset and a path that leaves the bundle are refused before anything is written", async () => {
  const parent = mkdtempSync(join(tmpdir(), "external-importers-6-"));
  try {
    const changed = copyBundle(parent);
    writeFileSync(join(changed.root, "assets/diagram.svg"), "<svg>changed</svg>\n");
    const out = join(parent, "changed-out");
    const first = capture();
    assert.equal(await main(["import", "notion", changed.root, "--out", out], first.io), 1);
    assert.match(first.logs.join("\n"), /import\.hash-mismatch/);
    assert.equal(existsSync(out), false, "an inconsistent bundle writes nothing");

    const escaped = copyBundle(join(parent, "second"));
    escaped.bundle.assets![0]!.path = "../outside.svg";
    writeFileSync(join(escaped.root, "bundle.json"), JSON.stringify(escaped.bundle, null, 2) + "\n");
    const second = capture();
    assert.equal(await main(["import", "notion", escaped.root], second.io), 1);
    assert.match(second.logs.join("\n"), /import\.bundle-invalid/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
