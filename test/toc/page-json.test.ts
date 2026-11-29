import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import type { Page } from "../../src/contracts/content.ts";
import { buildModel } from "../../src/model/build.ts";
import { pageJson } from "../../src/outputs/page-json.ts";
import { tool as getPage } from "../../src/mcp/tools/get_page.ts";

const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const schema = JSON.parse(readFileSync(new URL("../../schema/page-json.schema.json", import.meta.url), "utf8")) as object;
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

/** A temporary site holding `files`. */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "toc-json-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const SITE = {
  "mizzen.yml": "title: JSON\n",
  "plain.md": "---\ntitle: Plain\n---\n## One\n\n### Two\n",
  "flagged.md": "---\ntitle: Flagged\ntoc:\n  max: 4\n---\n## One {.no-toc}\n\n## Two\n",
  "off.md": "---\ntitle: Off\ntoc: false\n---\n## One\n",
};

/** Page JSON bodies by source file, plus the raw text. */
async function written(files: Record<string, string>) {
  const { site } = await buildModel(tree(files));
  const out = await pageJson.run(site, { renderPage: async () => "", report: () => undefined });
  const bySource = new Map<string, { text: string; body: any }>();
  for (const file of out) {
    const text = typeof file.contents === "string" ? file.contents : Buffer.from(file.contents).toString("utf8");
    const body = JSON.parse(text);
    bySource.set(body.source, { text, body });
  }
  return bySource;
}

test("a page without a flag writes the 0.2.7 bytes: no toc key anywhere", async () => {
  const plain = (await written(SITE)).get("plain.md")!;
  assert.ok(!plain.text.includes('"toc"'));
  assert.deepEqual(Object.keys(plain.body), ["url", "title", "description", "headings", "source", "lastModified", "tokens"]);
  assert.deepEqual(Object.keys(plain.body.headings[0]), ["depth", "id", "text"]);
  assert.equal(validate(plain.body), true, JSON.stringify(validate.errors));
});

test("excluded headings and a non-default range are written, in a stable place, and validate", async () => {
  const flagged = (await written(SITE)).get("flagged.md")!;
  assert.deepEqual(flagged.body.toc, { min: 2, max: 4 });
  assert.deepEqual(flagged.body.headings.map((h: any) => h.toc), [false, undefined]);
  assert.deepEqual(Object.keys(flagged.body.headings[0]), ["depth", "id", "text", "toc"]);
  assert.deepEqual(Object.keys(flagged.body).slice(0, 7), ["url", "title", "description", "headings", "source", "lastModified", "tokens"]);
  assert.equal(validate(flagged.body), true, JSON.stringify(validate.errors));
  const off = (await written(SITE)).get("off.md")!;
  assert.equal(off.body.toc, false);
  assert.equal(validate(off.body), true, JSON.stringify(validate.errors));
});

test("a site default that is not 2 to 3 is written on every page that inherits it", async () => {
  const pages = await written({ ...SITE, "mizzen.yml": "title: JSON\ntoc:\n  max: 5\n" });
  assert.deepEqual(pages.get("plain.md")!.body.toc, { min: 2, max: 5 });
  assert.deepEqual(pages.get("flagged.md")!.body.toc, { min: 2, max: 4 });
});

test("the schema rejects a toc that is not false or a range", () => {
  const base = { url: "/", title: "T", description: null, headings: [], source: "a.md", lastModified: null, tokens: 1 };
  assert.equal(validate({ ...base, toc: true }), false);
  assert.equal(validate({ ...base, toc: { min: 2 } }), false);
  assert.equal(validate({ ...base, headings: [{ depth: 2, id: "a", text: "A", toc: true }] }), false);
  assert.equal(validate({ ...base, toc: { min: 1, max: 6 } }), true);
});

test("MCP get_page returns the same fields, and leaves them out for a plain page", async () => {
  const root = tree(SITE);
  const { site } = await buildModel(root);
  const find = (query: string) => {
    const page = site.pages.find((p) => p.source.file === query);
    return page === undefined ? undefined : { page, source: page.source.file, trust: "authored" };
  };
  const call = async (source: string) => {
    const result = await getPage.handler({ page: source }, { site: { find, readable: () => true, access: undefined } } as any);
    return (result as any).data;
  };
  const flagged = await call("flagged.md");
  assert.deepEqual(flagged.toc, { min: 2, max: 4 });
  assert.deepEqual(flagged.headings.map((h: any) => h.toc), [false, undefined]);
  const plain = await call("plain.md");
  assert.ok(!("toc" in plain));
  assert.ok(plain.headings.every((h: any) => !("toc" in h)));
  assert.equal((await call("off.md")).toc, false);
});

test("a caller-supplied Page can omit toc and both serializers use the default range", async () => {
  const { site } = await buildModel(tree(SITE));
  const plain = site.pages.find((page) => page.source.file === "plain.md");
  assert.ok(plain);
  const { toc: _toc, ...rest } = plain;
  const page: Page = rest;

  const files = await pageJson.run({ ...site, pages: [page] }, { renderPage: async () => "", report: () => undefined });
  assert.equal(files.length, 1);
  assert.ok(!("toc" in JSON.parse(String(files[0]!.contents))));

  const result = await getPage.handler({ page: page.url }, {
    site: { find: () => ({ page, source: page.source.file, trust: "authored" }), readable: () => true, access: undefined },
  } as any);
  assert.ok(!("toc" in (result as any).data));
});
