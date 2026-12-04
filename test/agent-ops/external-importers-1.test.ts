// acc-029-external-importers-1: a build imports pinned local data offline and rejects a missing or inconsistent manifest
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli/index.ts";
import { readExternalBundle } from "../../src/import/external.ts";
import { readImportSource } from "../../src/import/source.ts";

const FIXTURE = fileURLToPath(new URL("../../fixtures/external-importers/notion", import.meta.url));

function capture() {
  const logs: string[] = [];
  const errors: string[] = [];
  return { logs, errors, io: { log: (message: string) => logs.push(message), error: (message: string) => errors.push(message) } };
}

test("the pinned bundle imports offline and the manifest names every page, asset, link, permission, and hash", async (t) => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls.push(String(input));
    throw new Error("the import must stay offline");
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  const read = readExternalBundle(readImportSource(FIXTURE), "notion");
  assert.equal(read.diagnostics.length, 0);
  assert.equal(read.bundle?.version, 1);
  assert.equal(read.bundle?.format, "notion");
  assert.deepEqual(read.bundle?.pages.map(({ path }) => path), ["Guide/Intro.md", "Guide/Setup.md", "Private.md"]);
  assert.deepEqual(read.bundle?.assets?.map(({ path }) => path), ["assets/diagram.svg"]);
  assert.equal(read.bundle?.links?.length, 1);
  assert.equal(read.bundle?.redirects?.length, 1);
  assert.equal(Object.keys(read.bundle?.hashes ?? {}).length, 4, "every page and asset has one content hash");

  const { logs, errors, io } = capture();
  const status = await main(["import", "notion", FIXTURE], io);
  assert.deepEqual(errors, []);
  assert.equal(status, 0);
  const report = logs.join("\n");
  assert.match(report, /^notion import of .* \(preview; nothing is written\)$/m);
  assert.match(report, /^ {2}Guide\/Intro\.md -> guide\/intro\.md {2}\/guide\/intro\/$/m);
  assert.match(report, /^ {2}assets\/diagram\.svg -> assets\/[0-9a-f]{16}-diagram\.svg/m);
  assert.deepEqual(calls, [], "the import made no network request");
});

test("a bundle without bundle.json is refused with the reason", async () => {
  const root = mkdtempSync(join(tmpdir(), "external-importers-1-"));
  try {
    writeFileSync(join(root, "Intro.md"), "# Intro\n");
    const { logs, io } = capture();
    const status = await main(["import", "notion", root], io);
    assert.equal(status, 1);
    assert.match(logs.join("\n"), /import\.bundle-missing/);
    assert.match(logs.join("\n"), /^1 manual item, 1 error\.$/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a page changed after it was locked is refused as inconsistent", async () => {
  const root = mkdtempSync(join(tmpdir(), "external-importers-1-"));
  try {
    cpSync(FIXTURE, root, { recursive: true });
    appendFileSync(join(root, "Guide/Intro.md"), "\nA later edit.\n");
    const { logs, io } = capture();
    const status = await main(["import", "notion", root], io);
    assert.equal(status, 1);
    assert.match(logs.join("\n"), /import\.hash-mismatch/);
    assert.match(logs.join("\n"), /Guide\/Intro\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
