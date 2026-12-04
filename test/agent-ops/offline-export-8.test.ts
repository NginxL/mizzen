// acc-029-offline-export-8: the bundle carries a local search index and a search client that calls no service, while
// the static contents and every page remain usable with JavaScript disabled.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildModel } from "../../src/model/build.ts";
import { exportOffline } from "../../src/outputs/offline/export.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/offline-export/metadata", import.meta.url));

test("#1963 the bundle searches locally and navigates without JavaScript", async () => {
  const { site } = await buildModel(FIXTURE);
  const result = await exportOffline(site, { root: FIXTURE, formats: ["html"] });
  const files = new Map(result.files.map((file) => [file.path, String(file.contents)]));
  const index = JSON.parse(files.get("search-index.json") ?? "null") as {
    version: number;
    pages: { url: string; title: string; path: string; text: string }[];
  };
  assert.equal(index.version, 1);
  assert.deepEqual(index.pages.map((page) => page.url), result.manifest.pages.map((page) => page.url));
  assert.ok(index.pages.some((page) => page.text.includes("Run the installer")), "page text is searchable");
  assert.ok(index.pages.every((page) => page.path.startsWith("pages/")));
  assert.ok(!/https?:\/\//.test(JSON.stringify(index)), "the index names no search service");

  const script = files.get("search.js");
  assert.ok(script !== undefined);
  assert.match(script, /search-index/);
  assert.match(script, /input\.addEventListener\("input"/);
  assert.ok(!/fetch\(|XMLHttpRequest|https?:\/\//.test(script), "the client never reads the network");

  const home = files.get("index.html") ?? "";
  assert.match(home, /<noscript>/);
  assert.match(home, /id="page-contents"/);
  assert.match(home, /href="pages\/guide\/install\/index\.html">Install</);
  assert.match(home, /id="search-index"/);
  assert.match(home, /src="search\.js" defer/);
  assert.ok(!home.includes("</script><script"), "the embedded index cannot end its script early");

  for (const page of result.manifest.pages) {
    const path = `pages${page.url.replace(/\/$/, "")}/index.html`;
    const html = files.get(path) ?? "";
    assert.match(html, /<nav aria-label="Contents">/, `${path} has a static contents`);
    assert.ok(!/<script\b/i.test(html), `${path} needs no script to show its contents`);
  }
});
