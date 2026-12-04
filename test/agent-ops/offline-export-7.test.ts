// acc-029-offline-export-7: the offline folder carries an index, every page, its assets, and relative navigation in a
// stable order; it opens from disk without a server, and two exports have identical bytes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildModel } from "../../src/model/build.ts";
import { exportOffline } from "../../src/outputs/offline/export.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/offline-export/metadata", import.meta.url));

test("#1962 the offline folder is a complete, server-free, reproducible bundle", async () => {
  const { site } = await buildModel(FIXTURE);
  const first = await exportOffline(site, { root: FIXTURE, formats: ["html"] });
  assert.deepEqual(first.problems, []);
  const files = new Map(first.files.map((file) => [file.path, file]));
  for (const path of [
    "index.html",
    "offline.css",
    "pages/guide/install/index.html",
    "pages/guide/operate/index.html",
    "offline-export.json",
    "offline-export-receipt.json",
    "print.html",
  ]) {
    assert.ok(files.has(path), `the bundle holds ${path}`);
  }
  const asset = first.manifest.assets.find((entry) => entry.path === "assets/diagram.png");
  assert.ok(asset && files.has(asset.bundlePath));

  assert.deepEqual(
    first.files.map((file) => file.path),
    [...first.files.map((file) => file.path)].sort(),
    "files come back in path order",
  );

  const install = String(files.get("pages/guide/install/index.html")?.contents);
  assert.ok(install.includes('href="../operate/index.html"'), "the link to the next page is relative");
  assert.ok(install.includes(`src="../../../${asset.bundlePath}"`), "the image resolves beside the page");
  assert.ok(!/href="\/(?!\/)/.test(install), "no internal link is root-absolute");
  assert.match(install, /<nav aria-label="Contents">/);
  assert.match(install, /aria-current="page">Install/);

  const index = String(files.get("index.html")?.contents);
  assert.match(index, /href="pages\/guide\/install\/index.html">Install/);
  assert.match(index, /href="pages\/guide\/operate\/index.html">Operate/);
  assert.match(index, /Field Manual/);
  assert.match(index, /Two pages that become a book/);

  const second = await exportOffline(site, { root: FIXTURE, formats: ["html"] });
  assert.equal(second.files.length, first.files.length);
  first.files.forEach((file, index) => {
    const other = second.files[index];
    assert.equal(other?.path, file.path);
    const bytes = (value: string | Uint8Array): string => (typeof value === "string" ? value : Buffer.from(value).toString("base64"));
    assert.equal(bytes(other!.contents), bytes(file.contents), `${file.path} has identical bytes`);
  });
});
