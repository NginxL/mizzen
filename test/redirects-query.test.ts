import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { htmlNodes } from "../src/content/html-text.ts";
import type { Page, Site } from "../src/contracts/content.ts";
import type { OutputContext } from "../src/contracts/output.ts";
import { DEFAULT_TOC } from "../src/model/toc.ts";
import { redirects } from "../src/outputs/redirects.ts";

const pos = { file: "a.md", line: 1, column: 1, endLine: 1, endColumn: 1 };

function page(url: string, extra: Partial<Page> = {}): Page {
  return {
    url,
    source: pos,
    frontMatter: {},
    title: url,
    lang: "en",
    dir: "ltr",
    headings: [],
    html: "",
    markdown: "",
    kind: "doc",
    toc: DEFAULT_TOC,
    ...extra,
  };
}

function site(pages: readonly Page[], redirectMap: Readonly<Record<string, string>>): Site {
  return {
    config: {
      title: "Example",
      base: "",
      lang: "en",
      dir: "ltr",
      languages: [],
      source: ".",
      include: [],
      exclude: [],
      navigation: "_data/navigation.yml",
      collections: {},
      feeds: {},
      defaults: [],
      theme: { options: {} },
      search: {},
      redirects: redirectMap,
      outputs: {},
    },
    pages,
    nav: {},
    collections: {},
    data: {},
  };
}

const ctx: OutputContext = {
  renderPage: () => Promise.reject(new Error("never")),
  report: () => {},
};

/** Runs the page's script against a fake location and returns the URL it replaces the location with. */
function landing(html: string, search: string, hash: string): string | undefined {
  const script = Array.from(htmlNodes(html)).find((node) => "tagName" in node && node.tagName === "script");
  assert.ok(script && "childNodes" in script, "the page has a script");
  const source = script.childNodes.map((node) => "value" in node ? node.value : "").join("");
  let replaced: string | undefined;
  const location = { search, hash, replace: (url: string) => (replaced = url) };
  vm.runInNewContext(source, { location });
  return replaced;
}

test("a redirect page keeps the query string and the fragment", async () => {
  const files = await redirects.run(site([], { "/old.html": "/new/" }), ctx);
  const html = String(files.find((f) => f.path === "old.html")?.contents);
  assert.equal(landing(html, "?q=node%2018", "#top"), "/new/?q=node%2018#top");
  assert.equal(landing(html, "", ""), "/new/");
  assert.equal(landing(html, "?a=1", ""), "/new/?a=1");
  assert.equal(landing(html, "", "#x"), "/new/#x");
  assert.ok(html.includes('<meta http-equiv="refresh" content="0; url=/new/">'), "the meta refresh stays as it was");
  assert.ok(html.includes('<a href="/new/">/new/</a>'), "the plain link stays as it was");
});

test("a fragment in the target wins over the old one, and a target query joins with &", async () => {
  const files = await redirects.run(site([], { "/a/": "/new/#own", "/b/": "/new/?v=2#own" }), ctx);
  const a = String(files.find((f) => f.path === "a/index.html")?.contents);
  const b = String(files.find((f) => f.path === "b/index.html")?.contents);
  assert.equal(landing(a, "?q=1", "#old"), "/new/?q=1#own");
  assert.equal(landing(b, "?q=1", "#old"), "/new/?v=2&q=1#own");
});

test("a query on the base path stays on that path in HTML and is stripped with the base in _redirects", async () => {
  const model = site([], { "/old.html": "/docs?v=2#top" });
  const files = await redirects.run({ ...model, config: { ...model.config, base: "/docs" } }, ctx);
  const html = String(files.find((f) => f.path === "old.html")?.contents);
  assert.equal(landing(html, "?q=1", ""), "/docs?v=2&q=1#top");
  assert.equal(files.find((f) => f.path === "_redirects")?.contents, "/old.html /?v=2#top 301\n");
});

test("a hostile query stays inert text", async () => {
  const files = await redirects.run(site([], { "/old.html": "/new/" }), ctx);
  const html = String(files.find((f) => f.path === "old.html")?.contents);
  const evil = '?q="</script><script>alert(1)</script>';
  assert.equal(landing(html, evil, ""), `/new/${evil}`);
  assert.ok(!html.includes("alert(1)"), "the page never contains a runtime value");
});

test("redirect_from and a record alias use the same forwarding page", async () => {
  const record = {
    collection: "rules",
    id: "r1",
    previousUrls: ["/rules/r1.html"],
  } as unknown as NonNullable<Page["record"]>;
  const model = site(
    [
      page("/guide/", { frontMatter: { redirect_from: "/old-guide.html" } }),
      page("/rules/r1/", { record }),
    ],
    {},
  );
  const files = await redirects.run(model, ctx);
  const guide = String(files.find((f) => f.path === "old-guide.html")?.contents);
  const alias = String(files.find((f) => f.path === "rules/r1.html")?.contents);
  assert.equal(landing(guide, "?q=1", "#t"), "/guide/?q=1#t");
  assert.equal(landing(alias, "?q=1", "#t"), "/rules/r1/?q=1#t");
});
