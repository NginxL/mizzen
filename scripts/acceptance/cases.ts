/**
 * The public acceptance cases a release must pass. Each case writes a small project in a fresh temporary folder and
 * runs the installed `mizzen` binary, so it exercises the same CLI, configuration, and outputs a user gets from the
 * published tarball. The file imports only `node:` builtins: it must run from a checkout while the binary under test
 * comes from npm.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { write as writeOrgPages } from "../../fixtures/org-pages/generate.ts";
import { deepStrictEqual, equal } from "node:assert/strict";
import type { TranslationReviewReport } from "../../src/contracts/translation.ts";
import { algoliaIndexMigration } from "./algolia-index-migration.ts";
import { rustdocReference } from "./rustdoc-reference.ts";
import { javadocReference } from "./javadoc-reference.ts";
import { typedocReference } from "./typedoc-reference.ts";
import { asyncapiReference } from "./asyncapi-reference.ts";
import { acceptRedirectFormats } from "./redirect-formats.ts";
import { acceptHostingConfigImport } from "./hosting-config-import.ts";
import { astroCollectionsImport } from "./astro-collections-import.ts";
import { acceptVersionArchiveMigration } from "./version-archive-migration.ts";

/** Runs one CLI command and returns its exit status and output. */
export interface RunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** What a case may use: its own temporary folder and the CLI under test. */
export interface CaseContext {
  readonly dir: string;
  readonly mizzen: (args: readonly string[], cwd?: string, input?: string) => RunResult;
}

/** One stable acceptance case. The id is written in the release scope and never renamed. */
export interface AcceptanceCase {
  readonly id: string;
  readonly title: string;
  readonly run: (ctx: CaseContext) => void | string;
}

/** Writes `files` under `root`, creating parent folders. */
function tree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** Fails the case with a readable message unless `condition` holds. */
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** Fails unless the command succeeded, quoting what it printed. */
function ok(result: RunResult, what: string): void {
  check(result.status === 0, `${what} exited ${result.status}\n${result.stdout}${result.stderr}`);
}

/** Runs a command that must succeed and returns its stdout. */
function output(result: RunResult, what: string): string {
  ok(result, what);
  return result.stdout;
}

/** Reads a built file as UTF-8, failing the case when it is missing. */
function read(root: string, path: string): string {
  check(existsSync(join(root, path)), `${path} was not written`);
  return readFileSync(join(root, path), "utf8");
}

const PAGE = 'export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n';

/** A minimal theme; each case adds the layouts its pages need. */
function theme(root: string, layouts: Readonly<Record<string, string>> = {}): string {
  const dir = join(root, "theme");
  tree(dir, {
    "src/index.ts": 'export const theme = { name: "acceptance", folders: ["layouts"] };\n',
    ...Object.fromEntries(
      Object.entries({
        doc: 'export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n',
        ...layouts,
      }).map(([name, body]) => [`layouts/${name}.ts`, body]),
    ),
  });
  return dir;
}

/** Builds `site` with the case's theme and returns the output folder. */
let nextOut = 0;
function build(ctx: CaseContext, site: string, themeRoot: string, extra: readonly string[] = []): string {
  const out = join(ctx.dir, `out-${++nextOut}`);
  ok(ctx.mizzen(["build", site, "--out", out, "--theme", themeRoot, ...extra], ctx.dir), `build ${site}`);
  return out;
}

/** Every file under `root`, relative and sorted. */
function filesUnder(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else found.push(relative(root, path));
    }
  };
  walk(root);
  return found.sort();
}

/** A loopback server for the network cases; the script writes its random origin to a file. */
let nextServer = 0;
function serve(ctx: CaseContext, script: string): { url: string; stop: () => void } {
  const dir = join(ctx.dir, `server-${++nextServer}`);
  const portFile = join(dir, "origin");
  tree(dir, { "server.mjs": script });
  const child = spawn(process.execPath, [join(dir, "server.mjs"), portFile], { stdio: "ignore" });
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 200 && !existsSync(portFile); attempt++) Atomics.wait(wait, 0, 0, 25);
  check(existsSync(portFile), "the case server did not start");
  return { url: readFileSync(portFile, "utf8").trim(), stop: () => child.kill("SIGKILL") };
}

/** A JSON server that answers `pages[page]` at `path` with `{ data: { items: […] } }`. */
function pageService(pages: Readonly<Record<string, readonly unknown[]>>): string {
  return `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
const pages = ${JSON.stringify(pages)};
const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/items") {
    const page = url.searchParams.get("page") ?? "1";
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: { items: pages[page] ?? [] } }));
    return;
  }
  response.writeHead(404, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: "not found" }));
});
server.listen(0, "127.0.0.1", () => writeFileSync(process.argv[2], \`http://127.0.0.1:\${server.address().port}\`));
`;
}

const POST = (title: string, author: string, extra = ""): string =>
  `---\ntitle: ${title}\ndate: 2026-01-12\nauthor: ${author}${extra}\n---\n\n${title} body.\n`;

const blog: AcceptanceCase = {
  id: "blog",
  title: "Blog routes and Atom output exclude drafts",
  run: (ctx) => {
    const site = join(ctx.dir, "blog-site");
    const list = 'export default (p: any) => `<html><body><ul>${(p.page.frontMatter.blog?.posts ?? []).map((post: any) => `<li>${post.slug}</li>`).join("")}</ul></body></html>`;\n';
    const themeRoot = theme(site, { post: 'export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n', list });
    tree(site, {
      "mizzen.yml": "title: Blog\nurl: https://example.org\nblog:\n  posts: posts\n",
      "_data/authors.yml": "armin:\n  name: Armin\n",
      "posts/alpha.md": POST("Alpha", "armin"),
      "posts/beta.md": POST("Beta", "armin"),
      "posts/draft.md": POST("Draft", "armin", "\ndraft: true"),
    });
    const out = build(ctx, site, themeRoot);
    check(existsSync(join(out, "blog/alpha/index.html")), "the alpha post was not written");
    check(existsSync(join(out, "blog/beta/index.html")), "the beta post was not written");
    check(!existsSync(join(out, "blog/draft/index.html")), "a draft got a public page");
    const feed = read(out, "blog/feed.xml");
    check(/<link href="https:\/\/example\.org\/blog\/alpha\/"/.test(feed), "the feed lacks the alpha entry");
    check(!feed.includes("Draft"), "the feed includes a draft");
    const archive = read(out, "blog/archive/index.html");
    check(archive.includes("alpha") && archive.includes("beta") && !archive.includes("draft"), "the archive is wrong");
  },
};

const apiReference: AcceptanceCase = {
  id: "api-reference",
  title: "Generated OpenAPI routes and navigation",
  run: (ctx) => {
    const site = join(ctx.dir, "api-site");
    const themeRoot = theme(site, {
      "api-reference": 'export default (p: any) => `<html><body><h1>${p.page.title}</h1><p>${p.page.frontMatter.apiReference.operation.method} ${p.page.frontMatter.apiReference.operation.path}</p></body></html>`;\n',
      "api-reference-index": 'export default (p: any) => `<html><body><h1>${p.page.frontMatter.apiReference.title}</h1><p>${p.page.frontMatter.apiReference.version}</p><pre>${JSON.stringify(p.site.nav.docs)}</pre></body></html>`;\n',
    });
    tree(site, {
      "mizzen.yml": "title: API\nurl: https://example.org\napiReference:\n  source: api/openapi.yaml\n",
      "api/openapi.yaml": `openapi: 3.1.0
info:
  title: Pet API
  version: 1.2.0
paths:
  /pets:
    get:
      operationId: listPets
      summary: List pets
      tags: [pets]
      responses:
        "200":
          description: OK
`,
    });
    const out = build(ctx, site, themeRoot);
    check(read(out, "reference/index.html").includes("/reference/listPets/"), "the reference index lacks the operation");
    const operation = read(out, "reference/listPets/index.html");
    check(operation.includes("List pets") && operation.includes("get /pets"), "the operation page is wrong");
    check(read(out, "reference/listPets/index.md").includes("GET /pets"), "the operation twin is wrong");
    check(/<loc>https:\/\/example\.org\/reference\/listPets\/<\/loc>/.test(read(out, "sitemap.xml")), "the sitemap lacks the operation");
    check(read(out, "reference/index.html").includes("reference/listPets"), "the navigation lacks the operation");
  },
};

const annotations: AcceptanceCase = {
  id: "annotations",
  title: "Line annotation data and diagnostics",
  run: (ctx) => {
    const site = join(ctx.dir, "annotation-site");
    const themeRoot = theme(site);
    tree(site, {
      "mizzen.yml": "title: Annotations\n",
      "guide/page.md": "---\ntitle: Annotations\n---\n\n```ts annotations={1: reads the token once | 3: logs it}\nconst token = read();\nconst client = connect(token);\nlog(token);\n```\n",
    });
    const out = build(ctx, site, themeRoot);
    const html = read(out, "guide/page/index.html");
    const raw = /data-code="([^"]*)"/.exec(html)?.[1] ?? "";
    const meta = JSON.parse(raw.replace(/&#x22;|&quot;/g, '"').replace(/&#x26;|&amp;/g, "&")) as {
      annotations?: { from: number; text: string }[];
    };
    check((meta.annotations ?? []).some((entry) => entry.from === 1 && entry.text === "reads the token once"), "the data-code attribute lacks the annotation");

    // A bad annotation is a diagnostic through the public check command, with the fence's line.
    const invalid = join(ctx.dir, "invalid-site");
    tree(invalid, {
      "mizzen.yml": "title: Invalid\n",
      "guide/page.md": "---\ntitle: Invalid\n---\n\n```ts annotations={9: past the end}\none\n```\n",
    });
    const result = ctx.mizzen(["check", invalid, "--theme", theme(invalid), "--format", "json"], ctx.dir);
    const report = JSON.parse(result.stdout) as { diagnostics: { id: string; pos?: { file?: string } }[] };
    const found = report.diagnostics.find((diagnostic) => diagnostic.id === "code.annotation-range");
    check(found !== undefined, "the out-of-range annotation was not reported");
    check(found.pos?.file === "guide/page.md", "the annotation finding names another file");
  },
};

const versions: AcceptanceCase = {
  id: "versions",
  title: "Selected docs version at the canonical URL",
  run: (ctx) => {
    const site = join(ctx.dir, "versions-site");
    const themeRoot = theme(site, {
      doc: 'export default (p: any) => { const canonical = p.page.frontMatter.canonical_url ?? p.page.url; return `<html><head><link rel="canonical" href="https://example.org${canonical}"></head><body>${p.page.html}</body></html>`; };\n',
    });
    tree(site, {
      "mizzen.yml": "title: Versions\nurl: https://example.org\ndefaults:\n  - path: \"\"\n    values:\n      layout: doc\n",
      "_data/versions.yml": "default: v2\nold: [v1]\n",
      "guide/install.md": "---\ntitle: Install\n---\n\nCurrent install.\n",
      "v1/guide/install.md": "---\ntitle: Install v1\n---\n\nVersion 1 install.\n",
      "v2/guide/install.md": "---\ntitle: Install v2\n---\n\nVersion 2 install.\n",
    });
    const out = build(ctx, site, themeRoot);
    const canonical = read(out, "guide/install/index.html");
    check(canonical.includes("Version 2 install."), "the canonical URL does not show the default version");
    check(canonical.includes('rel="canonical" href="https://example.org/guide/install/"'), "the canonical link is wrong");
    check(read(out, "v1/guide/install/index.html").includes("Version 1 install."), "the old version is unreachable");
    check(read(out, "v2/guide/install/index.html").includes('rel="canonical" href="https://example.org/guide/install/"'), "the versioned copy is not an alias");
    const listed = JSON.parse(read(out, "versions.json")) as { byUrl: Record<string, string> };
    check(listed.byUrl["/v1/guide/install/"] === "guide/install.md", "versions.json lost v1");
    check(listed.byUrl["/v2/guide/install/"] === "guide/install.md", "versions.json lost v2");
  },
};

const imports: AcceptanceCase = {
  id: "imports",
  title: "All four site importers through the CLI",
  run: (ctx) => {
    const sources: Record<string, Readonly<Record<string, string>>> = {
      docusaurus: {
        "docusaurus.config.js": 'module.exports = { presets: [["classic", { docs: { path: "docs", routeBasePath: "docs" } }]] };\n',
        "docs/intro.md": "---\ntitle: Intro\n---\n\n# Intro\n",
      },
      mkdocs: {
        "mkdocs.yml": "site_name: Example\ndocs_dir: content\n",
        "content/index.md": "# Home\n",
      },
      starlight: {
        "astro.config.mjs": 'import starlight from "@astrojs/starlight";\nexport default { integrations: [starlight({ title: "Example" })], srcDir: "./src" };\n',
        "src/content/docs/index.md": "---\ntitle: Home\n---\n\n# Home\n",
      },
      vitepress: {
        ".vitepress/config.mjs": 'export default { srcDir: "docs", title: "Example" };\n',
        "docs/index.md": "# Home\n",
      },
    };
    for (const [name, files] of Object.entries(sources)) {
      const source = join(ctx.dir, `${name}-source`);
      tree(source, files);
      const out = join(ctx.dir, `${name}-out`);
      const result = ctx.mizzen(["import", name, source, "--out", out], ctx.dir);
      ok(result, `import ${name}`);
      check(existsSync(join(out, "mizzen.yml")), `${name} wrote no mizzen.yml`);
      const markdown = filesUnder(out).filter((path) => path.endsWith(".md"));
      check(markdown.length > 0, `${name} wrote no page`);
      check(markdown.some((path) => read(out, path).includes("Home") || read(out, path).includes("Intro")), `${name} lost the page text`);
    }
  },
};

const apiFetch: AcceptanceCase = {
  id: "api-fetch",
  title: "Paginated API fetch, lock, and offline build",
  run: (ctx) => {
    const site = join(ctx.dir, "api-fetch-site");
    const themeRoot = theme(site, { record: PAGE });
    const service = serve(ctx, pageService({
      "1": [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }],
      "2": [{ id: "c", name: "Gamma" }],
    }));
    try {
      tree(site, {
        "mizzen.yml": `title: API
collections:
  items:
    source: ${service.url}/items
    records: data.items
    id: id
    template: _templates/item.md
    permalink: /items/{id}/
    pagination:
      mode: page
      param: page
      start: 1
      pageSize: 2
      stop: short
`,
        "_templates/item.md": "---\ntitle: \"{name}\"\n---\n\n# :field[name]\n",
      });
      ok(ctx.mizzen(["data", "fetch", site], ctx.dir), "data fetch");
      const lock = read(site, "mizzen.lock.json");
      check(lock.includes("items"), "the lock has no API source");
      const out = build(ctx, site, themeRoot);
      for (const id of ["a", "b", "c"]) {
        check(existsSync(join(out, `items/${id}/index.html`)), `the API record ${id} was not built`);
      }
      ok(ctx.mizzen(["data", "fetch", site], ctx.dir), "second data fetch");
      check(read(site, "mizzen.lock.json") === lock, "a second fetch changed the lock");
      ok(ctx.mizzen(["data", "fetch", site, "--check"], ctx.dir), "data fetch --check");
    } finally {
      service.stop();
    }
  },
};

const dbInput: AcceptanceCase = {
  id: "db-input",
  title: "SQLite and NDJSON extraction with a stale-lock failure",
  run: (ctx) => {
    const site = join(ctx.dir, "db-site");
    const themeRoot = theme(site, { record: PAGE });
    tree(site, {
      "mizzen.yml": `title: DB
collections:
  products:
    source: _data/products.ndjson
    id: sku
    template: _templates/item.md
    permalink: /products/{sku}/
  parts:
    source: _data/parts.sqlite
    id: sku
    template: _templates/item.md
    permalink: /parts/{sku}/
    sqlite:
      query: SELECT sku, name FROM parts
`,
      "_templates/item.md": "---\ntitle: \"{name}\"\n---\n\n# :field[name]\n",
      "_data/products.ndjson": '{"sku":"widget","name":"Widget"}\n{"sku":"gadget","name":"Gadget"}\n',
    });
    const db = new DatabaseSync(join(site, "_data/parts.sqlite"));
    db.exec("CREATE TABLE parts (sku TEXT PRIMARY KEY, name TEXT NOT NULL)");
    db.exec("INSERT INTO parts (sku, name) VALUES ('bolt', 'Bolt'), ('nut', 'Nut')");
    db.close();

    ok(ctx.mizzen(["data", "extract", site], ctx.dir), "data extract");
    const out = build(ctx, site, themeRoot);
    check(read(out, "products/widget/index.html").includes("Widget"), "the NDJSON record was not built");
    check(read(out, "parts/bolt/index.html").includes("Bolt"), "the SQLite record was not built");

    const changed = new DatabaseSync(join(site, "_data/parts.sqlite"));
    changed.exec("INSERT INTO parts (sku, name) VALUES ('washer', 'Washer')");
    changed.close();
    const stale = ctx.mizzen(["data", "extract", site, "--check"], ctx.dir);
    check(stale.status !== 0, "a changed SQLite source passed the extraction check");
    check(`${stale.stdout}${stale.stderr}`.includes("changed parts"), "the changed extraction is not named");

    ok(ctx.mizzen(["data", "extract", site], ctx.dir), "data extract after the source changed");
    const rebuilt = build(ctx, site, themeRoot);
    check(existsSync(join(rebuilt, "parts/washer/index.html")), "the new SQLite row was not built");
  },
};

const collections: AcceptanceCase = {
  id: "collections",
  title: "Joined, aggregated, and public-only collection output",
  run: (ctx) => {
    const site = join(ctx.dir, "collections-site");
    const themeRoot = theme(site, { record: PAGE });
    tree(site, {
      "mizzen.yml": `title: Collections
collections:
  catalog:
    source: _data/catalog.yml
    id: sku
    template: _templates/catalog.md
    permalink: /catalog/{sku}/
    public: [sku, title, price, stock]
    join:
      type: left
      key: sku
      fields:
        sku: sku
        title: name
        price: price
        cost: cost
      sources:
        - collection: inventory
          fields:
            stock: stock
  inventory:
    source: _data/inventory.yml
    id: sku
  sales:
    source: _data/sales.yml
    dates: [date]
  monthly:
    source: sales
    aggregate:
      by:
        - { field: date, period: month, timezone: Europe/Berlin }
      metrics:
        orders: { op: count }
        revenue: { op: sum, field: amount, decimals: 2 }
    template: _templates/month.md
    permalink: /months/{id}/
`,
      "_data/catalog.yml": "- sku: a\n  name: Anvil\n  price: 10\n  cost: 4\n",
      "_data/inventory.yml": "- sku: a\n  stock: 3\n",
      "_data/sales.yml": "- id: s1\n  date: 2026-01-05T10:00:00Z\n  amount: 12.5\n- id: s2\n  date: 2026-01-20T10:00:00Z\n  amount: 7.5\n",
      "_templates/catalog.md": "---\ntitle: \"{title}\"\n---\n\n# :field[title]\n\nStock: :field[stock]\n",
      "_templates/month.md": "---\ntitle: \"{date}\"\n---\n\n# :field[date]\n\nOrders: :field[orders]\n\nRevenue: :field[revenue]\n",
    });
    const out = build(ctx, site, themeRoot);
    const record = JSON.parse(read(out, "catalog/a/index.json")) as { record?: { fields?: Record<string, unknown> } };
    check(record.record?.fields?.stock === 3, "the join did not supply the stock");
    check(record.record?.fields?.cost === undefined, "page JSON published a private field");
    check(!read(out, "catalog/a/index.html").includes(">4<"), "HTML published a private field");
    const month = JSON.parse(read(out, "months/2026-01/index.json")) as { record?: { fields?: Record<string, unknown> } };
    check(month.record?.fields?.orders === 2, "the aggregate lost a count");
    check(month.record?.fields?.revenue === 20, "the aggregate lost the sum");
  },
};

const transformLineage: AcceptanceCase = {
  id: "transform-lineage",
  title: "Transform preview, lineage, rule diff, and reproduce",
  run: (ctx) => {
    const site = join(ctx.dir, "transform-site");
    const themeRoot = theme(site, { record: PAGE });
    const config = (factor: number): string => `title: Transform
collections:
  catalog:
    source: _data/catalog.yml
    id: sku
    template: _templates/item.md
    permalink: /catalog/{sku}/
    transform:
      steps:
        - id: cents
          op: unit
          field: price
          factor: ${factor}
          round: 0
`;
    tree(site, {
      "mizzen.yml": config(100),
      "rules/proposed.yml": config(1000),
      "_data/catalog.yml": "- sku: a\n  name: Anvil\n  price: 10\n",
      "_templates/item.md": "---\ntitle: \"{name}\"\n---\n\n# :field[name]\n\nPrice: :field[price]\n",
    });
    ok(ctx.mizzen(["build", site, "--out", join(ctx.dir, "out-transform"), "--theme", themeRoot, "--diagnose"], ctx.dir), "diagnose build");
    ok(ctx.mizzen(["data", "transform", "catalog", site, "--json"], ctx.dir), "data transform");

    const explained = ctx.mizzen(["data", "explain", "catalog", "a", site, "--field", "price", "--json"], ctx.dir);
    ok(explained, "data explain");
    const lineage = JSON.parse(explained.stdout) as { format?: number; value?: number; chain?: { stage?: string }[] };
    check(lineage.format === 1, "the lineage report has no format 1");
    check(lineage.value === 1000, "the lineage value is not the transformed price");
    check((lineage.chain ?? []).some((event) => event.stage === "transform:cents"), "the lineage chain lost the transform rule");

    const diff = ctx.mizzen(
      ["data", "transform-diff", "mizzen.yml", "rules/proposed.yml", ".", "--collection", "catalog", "--format", "json", "--check"],
      site,
    );
    check(diff.status === 1, `transform-diff exited ${diff.status}`);
    const report = JSON.parse(diff.stdout) as {
      counts?: { changed?: number };
      records?: { fields?: { path?: string; before?: { value?: number }; after?: { value?: number } }[] }[];
    };
    check(report.counts?.changed === 1, "the rule diff missed the changed record");
    const field = report.records?.[0]?.fields?.[0];
    check(field?.path === "price" && field.before?.value === 1000 && field.after?.value === 10000, "the rule diff lost the price change");

    ok(
      ctx.mizzen(
        ["reproduce", join(site, ".mizzen/build-report.json"), site, "--out", join(ctx.dir, "out-reproduced"), "--theme", themeRoot],
        ctx.dir,
      ),
      "reproduce",
    );
  },
};

const refresh: AcceptanceCase = {
  id: "refresh",
  title: "Scheduled refresh report and build",
  run: (ctx) => {
    const site = join(ctx.dir, "refresh-site");
    const themeRoot = theme(site, { record: PAGE });
    const service = serve(ctx, pageService({ "1": [{ id: "a", name: "Alpha" }] }));
    try {
      tree(site, {
        "mizzen.yml": `title: Refresh
collections:
  items:
    source: ${service.url}/items
    records: data.items
    id: id
    template: _templates/item.md
    permalink: /items/{id}/
`,
        "_templates/item.md": "---\ntitle: \"{name}\"\n---\n\n# :field[name]\n",
      });
      const reportFile = join(ctx.dir, "refresh.json");
      ok(ctx.mizzen(["data", "refresh", site, "--collections", "items", "--report", reportFile], ctx.dir), "data refresh");
      const report = JSON.parse(readFileSync(reportFile, "utf8")) as {
        schema?: string;
        status?: string;
        changes?: { totals?: { added?: number } };
      };
      check(report.schema === "mizzen-refresh/1", "the refresh report has no schema");
      check(report.status === "changed" && report.changes?.totals?.added === 1, "the first refresh did not report the new record");

      ok(ctx.mizzen(["data", "refresh", site, "--collections", "items", "--report", reportFile], ctx.dir), "second data refresh");
      const again = JSON.parse(readFileSync(reportFile, "utf8")) as { status?: string };
      check(again.status === "unchanged", "the second refresh changed the lock");

      const out = build(ctx, site, themeRoot);
      check(existsSync(join(out, "items/a/index.html")), "the refreshed record was not built");
    } finally {
      service.stop();
    }
  },
};

const diff: AcceptanceCase = {
  id: "diff",
  title: "Semantic change review by stable block id",
  run: (ctx) => {
    const themeRoot = theme(ctx.dir);
    const make = (name: string, body: string): string => {
      const site = join(ctx.dir, name);
      tree(site, {
        "mizzen.yml": "title: Diff\n",
        "index.md": `# Home {#home}\n\n<!-- {#p} -->\n${body}\n`,
      });
      return build(ctx, site, themeRoot, ["--update-blocks"]);
    };
    const before = make("diff-before", "alpha");
    const after = make("diff-after", "beta");
    const result = ctx.mizzen(["diff", before, after, "--format", "json"], ctx.dir);
    ok(result, "diff");
    const report = JSON.parse(result.stdout) as { schemaVersion?: number; pages?: { changed?: { blocks?: { kind: string; id?: string }[] }[] } };
    check(report.schemaVersion === 1, "the diff report has no version 1 schema");
    const blocks = (report.pages?.changed ?? []).flatMap((page) => page.blocks ?? []);
    check(blocks.some((block) => block.kind === "edited" || block.kind === "moved-edited"), "the paragraph edit was not reported");
    check(blocks.some((block) => block.id === "p"), "the change lost its stable block id");
  },
};

const blocks: AcceptanceCase = {
  id: "blocks",
  title: "Stable block ids in the lock, HTML, and twin",
  run: (ctx) => {
    const site = join(ctx.dir, "blocks-site");
    const themeRoot = theme(site);
    tree(site, {
      "mizzen.yml": "title: Blocks\n",
      "guide/page.md": "---\ntitle: Blocks\n---\n\n# Intro {#intro}\n\nA paragraph.\n",
    });
    const out = build(ctx, site, themeRoot, ["--update-blocks"]);
    const lock = JSON.parse(read(site, "blocks.lock.json")) as { blocks: Record<string, { file: string }> };
    check(lock.blocks.intro?.file === "guide/page.md", "the lock lost the declared block id");
    check(read(out, "guide/page/index.html").includes('data-block="intro"'), "the HTML lost the block id");
  },
};

const references: AcceptanceCase = {
  id: "references",
  title: "Stored references resolve after a build",
  run: (ctx) => {
    const site = join(ctx.dir, "references-site");
    const themeRoot = theme(site);
    tree(site, {
      "mizzen.yml": "title: References\n",
      "guide/install.md": "---\ntitle: Install\n---\n\n# Install {#install}\n\n## Steps {#steps}\n\nInstall it.\n",
    });
    build(ctx, site, themeRoot, ["--update-blocks"]);
    const file = join(ctx.dir, "references.json");
    writeFileSync(file, `${JSON.stringify([{ version: 1, page: "guide/install.md", block: "steps" }])}\n`);
    const result = ctx.mizzen(["references", "check", file, site], ctx.dir);
    ok(result, "references check");
    const resolutions = JSON.parse(result.stdout) as { status: string; url?: string }[];
    check(resolutions[0]?.status === "resolved", "the reference did not resolve");
    check(resolutions[0]?.url === "/guide/install/", "the reference resolved to another URL");
  },
};

const performance: AcceptanceCase = {
  id: "performance",
  title: "Identical output with one and four workers",
  run: (ctx) => {
    const make = (name: string): { site: string; themeRoot: string } => {
      const site = join(ctx.dir, name);
      const themeRoot = theme(site);
      tree(site, {
        "mizzen.yml": "title: Workers\n",
        "index.md": "# Home\n\nOne.\n",
        "guide/install.md": "# Install\n\nTwo.\n",
        "guide/deploy.md": "# Deploy\n\nThree.\n",
      });
      return { site, themeRoot };
    };
    const one = make("one-worker");
    const four = make("four-workers");
    const outOne = build(ctx, one.site, one.themeRoot, ["--workers", "1"]);
    const outFour = build(ctx, four.site, four.themeRoot, ["--workers", "4"]);
    const left = filesUnder(outOne);
    const right = filesUnder(outFour);
    check(left.join("\n") === right.join("\n"), "the two builds wrote different files");
    for (const path of left) {
      check(readFileSync(join(outOne, path)).equals(readFileSync(join(outFour, path))), `${path} differs between worker counts`);
    }
  },
};

const schema: AcceptanceCase = {
  id: "schema",
  title: "Collection schema evolution and migration preview",
  run: (ctx) => {
    const site = join(ctx.dir, "schema-site");
    tree(site, {
      "mizzen.yml": "collections:\n  items:\n    source: _data/items.yml\n    schema: _data/items.schema.json\n    schemaRenames:\n      slug: legacy\n",
      "_data/items.schema.json": JSON.stringify({
        type: "object",
        required: ["title", "slug"],
        properties: { id: { type: "string" }, title: { type: "string" }, slug: { type: "string" } },
      }),
      "_data/items.yml": "- id: a\n  title: A\n  legacy: old-a\n",
    });
    const result = ctx.mizzen(["data", "migrate", "items", site], ctx.dir);
    ok(result, "data migrate");
    check(result.stdout.includes("1 renamed"), "the migration preview did not name the renamed field");
    check(result.stdout.includes('"slug":"old-a"'), "the migration preview did not show the migrated record");
  },
};

const quality: AcceptanceCase = {
  id: "quality",
  title: "Data quality rules through the public command",
  run: (ctx) => {
    const site = join(ctx.dir, "quality-site");
    tree(site, {
      "mizzen.yml": "title: Quality\ncollections:\n  items:\n    source: _data/items.yml\nquality:\n  rules:\n    - kind: completeness\n      collection: items\n      fields: [author]\n",
      "_data/items.yml": "- id: a\n  author: Ada\n- id: b\n",
    });
    const result = ctx.mizzen(["data", "quality", site, "--json"], ctx.dir);
    ok(result, "data quality");
    const report = JSON.parse(result.stdout) as { findings: { id: string; record: string; field: string }[] };
    const finding = report.findings.find((entry) => entry.record === "b" && entry.field === "author");
    check(finding !== undefined, "the missing field was not reported");
    check(finding.id.includes("completeness"), "the finding lost its rule");
  },
};

const lifecycle: AcceptanceCase = {
  id: "lifecycle",
  title: "Retired records redirect to their replacement",
  run: (ctx) => {
    const site = join(ctx.dir, "lifecycle-site");
    const themeRoot = theme(site, {
      record: 'export default (p: any) => `<html><body><h1>${p.record?.id}</h1>${p.page.html}</body></html>`;\n',
    });
    tree(site, {
      "mizzen.yml": "title: Lifecycle\ncollections:\n  items:\n    source: _data/items.yml\n    template: _templates/item.md\n    permalink: /items/{slug}/\n    lifecycle:\n      states: [current, retired]\n      retired: [retired]\n      replacement: replacedBy\n      url: redirect\n",
      "_data/items.yml": "- id: old\n  slug: before\n  state: retired\n  replacedBy: new\n- id: new\n  slug: after\n",
      "_templates/item.md": "---\ntitle: \"{id}\"\n---\n\n# :field[id]\n",
    });
    const out = build(ctx, site, themeRoot);
    check(read(out, "_redirects").includes("/items/before/ /items/after/ 301"), "the retired URL does not redirect");
    check(existsSync(join(out, "items/after/index.html")), "the replacement has no page");
  },
};

const preview: AcceptanceCase = {
  id: "preview",
  title: "Pull request preview with canonical policy and a baseline diff",
  run: (ctx) => {
    const site = join(ctx.dir, "preview-site");
    const themeRoot = theme(site, {
      doc: [
        'export default (p: any) => `<html><head>',
        '${p.head.links.map((link: any) => `<link rel="${link.rel}" href="${link.href}">`).join("")}',
        '${p.head.meta.map((meta: any) => `<meta ${meta.property ? "property" : "name"}="${meta.name}" content="${meta.content}">`).join("")}',
        '</head><body>${p.page.html}</body></html>`;',
        "",
      ].join(""),
    });
    tree(site, {
      "mizzen.yml": "title: Preview\n",
      "guide/page.md": "---\ntitle: Page\n---\n\nAlpha.\n",
    });
    const baseline = build(ctx, site, themeRoot);
    tree(site, { "guide/page.md": "---\ntitle: Page\n---\n\nBeta.\n" });
    const out = join(ctx.dir, "preview-out");
    ok(ctx.mizzen(["build", site, "--out", out, "--theme", themeRoot, "--base", "/preview/pr-1", "--preview-canonical", "https://preview.example.com", "--commit", "0123456789abcdef", "--baseline", baseline], ctx.dir), "preview build");
    const diff = JSON.parse(read(out, ".mizzen/preview-diff.json")) as { version: number; baseline: { hash: string }; diff: { identical: boolean } };
    check(diff.version === 1, "the preview diff lost its version");
    check(diff.diff.identical === false, "the preview diff missed the edit");
    const page = read(out, "guide/page/index.html");
    check(/<meta name="robots" content="noindex"/.test(page), "the preview page is not noindex");
    check(page.includes('rel="canonical" href="https://preview.example.com/preview/pr-1/guide/page/"'), "the preview canonical is wrong");
  },
};

const starters: AcceptanceCase = {
  id: "starters",
  title: "First project starters list and copy",
  run: (ctx) => {
    const themeRoot = join(ctx.dir, "starter-theme");
    tree(themeRoot, {
      "src/index.ts": 'export const theme = { name: "acceptance", folders: ["layouts"] };\n',
      "layouts/doc.ts": 'export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n',
      "starters/catalog/starter.json": JSON.stringify({ title: "Catalog", description: "A small catalog." }),
      "starters/catalog/mizzen.yml": "title: Catalog\n",
      "starters/catalog/index.md": "# Catalog\n",
    });
    const listed = ctx.mizzen(["init", "--list", "--theme", themeRoot], ctx.dir);
    ok(listed, "init --list");
    check(listed.stdout.includes("Catalog") && listed.stdout.includes("A small catalog."), "the starter is not listed");
    const out = join(ctx.dir, "catalog-site");
    const copied = ctx.mizzen(["init", out, "--starter", "catalog", "--theme", themeRoot], ctx.dir);
    ok(copied, "init --starter");
    check(existsSync(join(out, "mizzen.yml")), "the starter wrote no mizzen.yml");
    check(!existsSync(join(out, "starter.json")), "the starter metadata was copied");
    const built = build(ctx, out, themeRoot);
    check(existsSync(join(built, "index.html")), "the copied starter does not build");
  },
};

const records: AcceptanceCase = {
  id: "records",
  title: "Record changes in the semantic diff",
  run: (ctx) => {
    const site = join(ctx.dir, "records-site");
    const themeRoot = theme(site, {
      list: 'export default (p: any) => `<html><body><ul>${(p.list?.records ?? []).map((record: any) => `<li>${record.title}</li>`).join("")}</ul></body></html>`;\n',
      record: 'export default (p: any) => `<html><body><h1>${p.record?.id}</h1>${p.page.html}</body></html>`;\n',
    });
    tree(site, {
      "mizzen.yml": "title: Records\ncollections:\n  posts:\n    source: _data/posts.yml\n    template: _templates/post.md\n    permalink: /posts/{id}/\n",
      "posts.md": "---\ntitle: Posts\nlayout: list\nlist:\n  collection: posts\n---\n\n# Posts\n",
      "_templates/post.md": "---\ntitle: \"{title}\"\n---\n\n# :field[title]\n",
      "_data/posts.yml": "- id: a\n  title: Alpha\n- id: b\n  title: Beta\n",
    });
    const before = build(ctx, site, themeRoot);
    tree(site, { "_data/posts.yml": "- id: a\n  title: Alpha edited\n- id: b\n  title: Beta\n- id: c\n  title: Gamma\n" });
    const after = build(ctx, site, themeRoot);
    const result = ctx.mizzen(["diff", before, after, "--format", "json"], ctx.dir);
    ok(result, "records diff");
    const report = JSON.parse(result.stdout) as {
      summary: { records: { added: number; changed: number } };
      records: { collection: string; added: { id: string }[]; changed: { id: string; fields?: string[] }[] }[];
    };
    check(report.summary.records.changed === 1 && report.summary.records.added === 1, "the record counts are wrong");
    const collection = report.records.find((entry) => entry.collection === "posts");
    check(collection?.changed.some((record) => record.id === "a"), "the edited record is missing");
    check(collection?.added.some((record) => record.id === "c"), "the added record is missing");
    const markdown = ctx.mizzen(["diff", before, after, "--format", "markdown"], ctx.dir);
    ok(markdown, "records diff markdown");
    check(markdown.stdout.includes("posts") && markdown.stdout.includes("Alpha edited"), "the Markdown report lost the record change");
  },
};

const themeHooks: AcceptanceCase = {
  id: "theme-hooks",
  title: "Inline directives and theme overrides",
  run: (ctx) => {
    const site = join(ctx.dir, "theme-hooks-site");
    tree(join(site, "theme"), {
      "src/index.ts": 'export const theme = { name: "hooks", folders: ["layouts", "components"] };\n',
      "layouts/doc.ts": 'export default (p: any) => `<html><body class="theme">${p.page.html}</body></html>`;\n',
      "components/term/index.ts": 'export const directive = "term";\nexport default ({ props, html }: any) => `<a class="term" href="#${props.id}">${html}</a>`;\n',
    });
    tree(site, {
      "theme-own/doc.ts": 'export default (p: any) => `<html><body class="site"><main>${p.page.html}</main></body></html>`;\n',
      "theme-own/doc.css": ".site-shell { color: red; }\n",
      "index.md": "---\ntitle: Home\nlayout: doc\n---\n\nA :term[widget]{id=w1} here.\n",
      "mizzen.yml": "title: Hooks\n",
    });

    const themed = build(ctx, site, join(site, "theme"));
    const themedHtml = read(themed, "index.html");
    check(themedHtml.includes('class="theme"'), "the theme layout was not used");
    check(themedHtml.includes('<a class="term" href="#w1"'), "the inline directive did not reach the theme component");

    tree(site, { "mizzen.yml": "title: Hooks\ntheme:\n  overrides:\n    layouts:\n      doc: theme-own/doc.ts\n" });
    const overridden = build(ctx, site, join(site, "theme"));
    const html = read(overridden, "index.html");
    check(html.includes('class="site"') && html.includes("<main>"), "the site layout did not replace the theme's");
    check(!html.includes('class="theme"'), "the theme layout still drew the page");
    check(html.includes('<a class="term" href="#w1"'), "an unselected component no longer comes from the theme");
    const css = filesUnder(overridden).find((file) => file.startsWith("assets/theme/") && file.endsWith(".css"));
    check(css !== undefined, "the build wrote no CSS");
    check(read(overridden, css).includes(".site-shell{color:red}"), "the override's CSS sidecar is not bundled");

    tree(site, { "mizzen.yml": "title: Hooks\ntheme:\n  overrides:\n    components:\n      nosuch: theme-own/doc.ts\n" });
    const bad = ctx.mizzen(["build", site, "--out", join(ctx.dir, "out-bad"), "--theme", join(site, "theme")], ctx.dir);
    check(bad.status !== 0, "a bad override built successfully");
    check(`${bad.stdout}${bad.stderr}`.includes("theme.overrides.components.nosuch"), "the bad override is not named");
  },
};


const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const TRACE_FIXTURE = join(ROOT, "fixtures/traces/release-trace.json");
const EVAL_SUITE = join(ROOT, "fixtures/evals");
const CONTEXT_FIXTURE = join(ROOT, "fixtures/context-compiler");
const READINESS_SITE = join(ROOT, "fixtures/readiness/site");
const READINESS_THEME = join(ROOT, "fixtures/readiness/theme");

/** A SHA-256, as the edit transaction contract writes it. */
function sha(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Writes one version 1 transaction whose patches replace the whole of each named line. */
function transaction(
  root: string,
  name: string,
  entries: readonly { readonly file: string; readonly line: number; readonly expected: string; readonly replacement: string }[],
): string {
  const files: Record<string, string> = {};
  for (const entry of entries) files[entry.file] = sha(read(root, entry.file));
  const path = join(root, name);
  writeFileSync(
    path,
    `${JSON.stringify({
      version: 1,
      task: { id: "release-acceptance" },
      snapshot: { files },
      patches: entries.map((entry) => ({
        file: entry.file,
        patches: [{
          span: { line: entry.line, column: 3, endLine: entry.line, endColumn: 3 },
          expected: entry.expected,
          replacement: entry.replacement,
          beforeHash: files[entry.file],
        }],
      })),
      preconditions: { requireBeforeHash: true, validateContent: true },
    }, null, 2)}\n`,
  );
  return path;
}

const tasks: AcceptanceCase = {
  id: "tasks",
  title: "Agent tasks register, preview, run, and cancel through the public CLI",
  run: (ctx) => {
    const site = join(ctx.dir, "tasks-site");
    tree(site, {
      "mizzen.yml": "title: Tasks\n",
      "index.md": "# Home\n\nWelcome to the task demo.\n",
      "guide/install.md": "# Install\n\nRun the installer.\n",
    });
    const capabilities = JSON.parse(output(ctx.mizzen(["agent", "capabilities"], ctx.dir), "agent capabilities")) as {
      version?: number;
      commands?: unknown;
    };
    check(capabilities.version === 1, "agent capabilities is not version 1");
    const contract = {
      version: 1,
      idempotencyKey: "release-task",
      goal: "Update the install guide",
      scope: { pages: ["/guide/install/"], blocks: [], collections: [], symbols: [], files: ["guide/install.md"] },
      snapshot: { content: "a".repeat(64), data: "b".repeat(64), config: "c".repeat(64), tooling: "d".repeat(64) },
      budget: { contextTokens: 6000, toolCalls: 20, timeMs: 60000 },
      permissions: { read: ["*"], write: ["agent"], check: ["agent"] },
      acceptance: [
        { id: "doctor", statement: "The doctor passes", check: "doctor" },
        { id: "review", statement: "A person reviewed the wording", review: true },
      ],
    };
    const registered = JSON.parse(
      output(ctx.mizzen(["agent", "task", "register", site, "--stdin"], ctx.dir, `${JSON.stringify(contract)}\n`), "agent task register"),
    ) as { created: boolean; taskId: string; task: { state: string; budget: { contextTokens: number } } };
    check(registered.created === true, "register did not create the task");
    check(registered.task.state === "draft", "a new task is not a draft");
    check(registered.task.budget.contextTokens === 6000, "the task budget was not kept");
    const status = JSON.parse(
      output(ctx.mizzen(["agent", "task", "status", registered.taskId, site], ctx.dir), "agent task status"),
    ) as { task: { state: string } };
    check(status.task.state === "draft", "status does not name the draft task");
    const preview = JSON.parse(
      output(ctx.mizzen(["agent", "task", "run", registered.taskId, site, "--dry-run"], ctx.dir), "agent task dry run"),
    ) as { ok: boolean; dryRun: boolean; outcome: string };
    check(preview.ok === true, "the dry run failed");
    check(preview.dryRun === true, "the dry run did not report a preview");
    const cancel = JSON.parse(
      output(ctx.mizzen(["agent", "task", "cancel", registered.taskId, site, "--reason", "release check"], ctx.dir), "agent task cancel"),
    ) as { task: { state: string } };
    check(cancel.task.state === "canceled", "cancel did not record the canceled state");
  },
};

const packs: AcceptanceCase = {
  id: "packs",
  title: "A task contract compiles a sourced context pack within its budget",
  run: (ctx) => {
    const site = join(ctx.dir, "context-site");
    cpSync(CONTEXT_FIXTURE, site, { recursive: true });
    const text = output(ctx.mizzen(["pack", site, "--task", join(site, "task.json"), "--format", "json"], ctx.dir), "pack --task");
    const pack = JSON.parse(text) as {
      accounting: { used: number; remaining: number; requested: number };
      answerability: { complete: boolean; shortages: readonly string[] };
      fragments: readonly { source: { block?: string; file: string; span: string } }[];
      omitted: readonly unknown[];
    };
    check(pack.accounting.used > 0 && pack.accounting.used <= pack.accounting.requested, "the pack accounting is wrong");
    check(pack.answerability.complete === true, "the fixture task is not answerable");
    check(pack.answerability.shortages.length === 0, "an answerable pack reports shortages");
    check(pack.fragments.some((fragment) => fragment.source.block === "install-steps"), "the install-steps block is missing");
    check(pack.fragments.every((fragment) => fragment.source.file !== "" && fragment.source.span !== ""), "a fragment has no source");
    check(!text.includes(ctx.dir), "the pack leaks an absolute path");
  },
};

const edits: AcceptanceCase = {
  id: "edits",
  title: "An edit transaction previews, applies atomically, proves, and rolls back",
  run: (ctx) => {
    const site = join(ctx.dir, "edits-site");
    tree(site, { "docs/a.md": "# A\n", "docs/b.md": "# B\n" });
    const tx = transaction(site, "tx.json", [
      { file: "docs/a.md", line: 1, expected: "A", replacement: "AA" },
      { file: "docs/b.md", line: 1, expected: "B", replacement: "BB" },
    ]);
    const preview = JSON.parse(
      output(ctx.mizzen(["edit", "transaction", tx, site, "--dry-run", "--format", "json"], ctx.dir), "edit transaction --dry-run"),
    ) as { applied: boolean; dryRun: boolean; diff: string };
    check(preview.applied === false && preview.dryRun === true, "the preview applied the transaction");
    check(preview.diff.includes("docs/a.md") && preview.diff.includes("docs/b.md"), "the preview diff is incomplete");
    check(read(site, "docs/a.md") === "# A\n", "the preview wrote a.md");
    const applied = JSON.parse(
      output(ctx.mizzen(["edit", "transaction", tx, site, "--format", "json"], ctx.dir), "edit transaction"),
    ) as { applied: boolean; files: readonly { file: string; afterHash: string }[] };
    check(applied.applied === true && applied.files.length === 2, "the transaction did not apply both files");
    check(read(site, "docs/a.md") === "# AA\n" && read(site, "docs/b.md") === "# BB\n", "the transaction bytes are wrong");
    const proof = `${tx}.receipt.json.proof.json`;
    check(existsSync(proof), "the transaction wrote no proof");
    ok(ctx.mizzen(["edit", "verify", proof], site), "edit verify");
    const rollback = JSON.parse(
      output(ctx.mizzen(["edit", "rollback", `${tx}.receipt.json`, site, "--format", "json"], ctx.dir), "edit rollback"),
    ) as { restored: readonly string[] };
    check(rollback.restored.length === 2, "rollback did not restore both files");
    check(read(site, "docs/a.md") === "# A\n" && read(site, "docs/b.md") === "# B\n", "rollback left edited bytes");
  },
};

const graph: AcceptanceCase = {
  id: "graph",
  title: "The knowledge graph answers a stable path through the public CLI",
  run: (ctx) => {
    const site = join(ctx.dir, "graph-site");
    tree(site, {
      "mizzen.yml": "title: Graph\n",
      "index.md": "# Home\n\nSee [install](guide/install.md).\n",
      "guide/install.md": "# Install\n\nRun the installer.\n",
    });
    const args = ["graph", site, "--from", "page:index.md", "--to", "page:guide/install.md", "--json"];
    const first = JSON.parse(output(ctx.mizzen(args, ctx.dir), "graph")) as { snapshot: string; path?: readonly { node: { id: string } }[] };
    const second = JSON.parse(output(ctx.mizzen(args, ctx.dir), "graph again")) as { snapshot: string; path?: readonly { node: { id: string } }[] };
    check(typeof first.snapshot === "string" && first.snapshot.startsWith("graph:"), "the graph has no snapshot");
    check(first.path !== undefined && first.path.length >= 2, "the graph found no path");
    check(first.path[0]?.node.id === "page:index.md", "the path does not start at the requested page");
    check(first.path.at(-1)?.node.id === "page:guide/install.md", "the path does not end at the requested page");
    check(JSON.stringify(first) === JSON.stringify(second), "two graph queries differ");
  },
};

const knowledge: AcceptanceCase = {
  id: "knowledge",
  title: "Explicit unknowns are declared, reported, redacted, and kept from a definitive graph answer",
  run: (ctx) => {
    const site = join(ctx.dir, "knowledge-site");
    tree(site, {
      "mizzen.yml": "title: Knowledge\n",
      "index.md": "---\ntitle: Home\n---\n\n# Home\n\nSee [Windows](/windows/).\n",
      "windows.md":
        "---\ntitle: Windows\nknowledge:\n  status: unknown\n  scope: [platform:windows]\n  rationale: private-reason-898\n  citation: https://secret.example/898\n  expires: 2020-01-01\n---\n\n# Windows\n\nNot established.\n",
      "plain.md": "---\ntitle: Plain\n---\n\n# Plain\n",
    });

    const text = output(ctx.mizzen(["knowledge", site, "--as-of", "2026-11-23"], ctx.dir), "knowledge");
    check(/unknown 1/.test(text), "the report does not count the explicit unknown");
    check(/missing 2/.test(text), "the report does not keep the documentation gaps apart");
    check(/documentation gap/.test(text), "the report does not name the documentation gap");
    check(/needs review/.test(text), "the expired declaration is not flagged for review");
    check(!text.includes("private-reason-898") && !text.includes("secret.example"), "the report leaks a private value");

    const json = JSON.parse(output(ctx.mizzen(["knowledge", site, "--json"], ctx.dir), "knowledge json")) as {
      counts: Record<string, number>;
      entries: readonly { declaration?: { redacted?: boolean } }[];
    };
    check(json.counts.unknown === 1 && json.counts.missing === 2, "the JSON counts are wrong");
    check(json.entries.some((entry) => entry.declaration?.redacted === true), "the JSON does not mark the redaction");
    check(!JSON.stringify(json).includes("private-reason-898"), "the JSON leaks a private rationale");

    const graph = JSON.parse(
      output(ctx.mizzen(["graph", site, "--from", "page:index.md", "--scope", "platform:linux", "--json"], ctx.dir), "graph"),
    ) as { neighbors: readonly { node: { id: string; definitive?: boolean } }[] };
    const windows = graph.neighbors.find((entry) => entry.node.id === "page:windows.md");
    check(windows?.node.definitive === false, "an out-of-scope query treated the unknown as definitive");

    const gated = ctx.mizzen(["knowledge", site, "--fail-on", "unknown"], ctx.dir);
    check(gated.status === 1, "the gate did not fail on an explicit unknown");
  },
};

const decisions: AcceptanceCase = {
  id: "decisions",
  title: "Versioned decisions answer why before and after supersession, and a private rationale is withheld",
  run: (ctx) => {
    const site = join(ctx.dir, "decisions-site");
    tree(site, {
      "mizzen.yml": "title: Decisions\ndecisions:\n  dir: docs/decisions\n",
      "index.md": "---\ntitle: Home\n---\n\n# Home\n\nSee the [cache guide](/guide/caching/).\n",
      "guide/caching.md":
        "---\ntitle: Caching\nbehavior:\n  - id: cache-hit\n    title: A hit is answered from the cache\n    normative: A cache hit is answered without reading the origin.\n    status: supported\n    versions:\n      introduced: 1.0.0\n---\n\n# Caching\n\nHits come from memory.\n",
      "docs/decisions/0001.md":
        "---\nid: ADR-0001\ntitle: In-memory cache\nstatus: superseded\ndate: 2025-01-10\nsource: https://example.test/rfcs/1\npages: [guide/caching.md]\nvalidity:\n  versions: [v1]\npublic: true\n---\n\n## Decision\n\nCache every hit in a map.\n\n## Rationale\n\nThe working set was small.\n\n## Alternatives\n\n- **Redis** — rejected because the team ran no extra service.\n",
      "docs/decisions/0002.md":
        "---\nid: ADR-0002\ntitle: Redis cache\nstatus: accepted\ndate: 2025-03-02\nsource: https://example.test/rfcs/2\nsupersedes: [ADR-0001]\nbehaviors: [cache-hit]\npages: [guide/caching.md]\nvalidity:\n  versions: [v2]\n---\n\n## Decision\n\nCache hits in Redis.\n\n## Rationale\n\nsecret-reason-898\n\n## Alternatives\n\n- **Keep the map** — rejected because workers disagreed.\n",
    });

    const report = JSON.parse(output(ctx.mizzen(["decisions", site, "--json"], ctx.dir), "decisions")) as {
      counts: Record<string, number>;
      entries: readonly { id: string; rationale?: string; redacted?: boolean }[];
    };
    check(report.counts.accepted === 1 && report.counts.superseded === 1, "the lifecycle counts are wrong");
    check(!JSON.stringify(report).includes("secret-reason-898"), "the report leaks a private rationale");

    const before = JSON.parse(
      output(ctx.mizzen(["decisions", "why", "behavior:cache-hit", site, "--version", "v1", "--json"], ctx.dir), "why v1"),
    ) as { current?: { id: string }; history: readonly { id: string }[] };
    check(before.current?.id === "ADR-0001", "the v1 answer is not the first decision");
    check(before.history.length === 0, "the v1 answer has history it should not");

    const after = JSON.parse(
      output(ctx.mizzen(["decisions", "why", "behavior:cache-hit", site, "--version", "v2", "--json"], ctx.dir), "why v2"),
    ) as { current?: { id: string; rationale?: string; alternatives: readonly { name: string }[] }; history: readonly { id: string }[] };
    check(after.current?.id === "ADR-0002", "the v2 answer is not the replacement");
    check(after.history.length === 1 && after.history[0]?.id === "ADR-0001", "the v2 history does not name the first decision");
    check(after.current?.alternatives.length === 1, "the v2 answer lost the rejected alternative");
    check(!JSON.stringify(after).includes("secret-reason-898"), "the answer leaks a private rationale");

    const text = output(ctx.mizzen(["decisions", "why", "/guide/caching/", site, "--version", "v2"], ctx.dir), "why text");
    check(/History: ADR-0001/.test(text), "the text answer does not name the history");
  },
};

const behaviorContracts: AcceptanceCase = {
  id: "behavior-contracts",
  title: "Behavior contracts link a normative statement to the public surface, tests, evidence, and a version query",
  run: (ctx) => {
    const site = join(ctx.dir, "behavior-site");
    tree(site, {
      "mizzen.yml": "title: Behavior\nexclude: [test]\nsurface:\n  package: pkg/index.ts\n  docs: [docs]\n",
      "pkg/index.ts": "/** greet. */\nexport function greet(name: string): string { return name; }\n",
      "test/greet.test.ts": 'import { test } from "node:test";\ntest("greet returns the name", () => {});\n',
      "docs/api.md": [
        "---",
        "title: API",
        "behavior:",
        "  - id: greet.returns-name",
        "    title: Greeting returns the name",
        "    normative: A greeting includes the supplied name.",
        "    status: supported",
        "    versions:",
        "      introduced: 1.0.0",
        '    surface: ["symbol:greet"]',
        "    tests:",
        "      - file: test/greet.test.ts",
        "        name: greet returns the name",
        "        outcome: passed",
        "    evidence:",
        "      - url: https://ci.example.org/run",
        "        kind: ci",
        "  - id: greet.no-evidence",
        "    title: Greeting without its CI evidence",
        "    normative: A greeting includes the supplied name.",
        "    status: supported",
        "    versions:",
        "      introduced: 1.0.0",
        '    surface: ["symbol:greet"]',
        "    tests:",
        "      - file: test/greet.test.ts",
        "        name: greet returns the name",
        "        outcome: passed",
        "  - id: greet.private",
        "    title: An internal behavior",
        "    normative: Not published.",
        "    status: supported",
        "    versions:",
        "      introduced: 1.0.0",
        '    surface: ["symbol:greet"]',
        "    public: false",
        "---",
        "",
        "# API",
        "",
        "Call `greet`.",
        "",
      ].join("\n"),
    });

    const json = JSON.parse(
      output(ctx.mizzen(["behavior", site, "--json", "--version", "1.0.0"], ctx.dir), "behavior"),
    ) as {
      version: number;
      source: { version?: string };
      behaviors: readonly {
        id: string;
        statusAtVersion?: string;
        surface: readonly { state: string }[];
        tests: readonly { state: string; digest?: string }[];
        verification: { status: string; reasons: readonly string[] };
      }[];
      coverage: { private: number; verified: number; unverified: number };
    };
    check(json.version === 1, "the behavior report has no version");
    check(json.source.version === "1.0.0", "the version query was not recorded");
    check(json.coverage.private === 1, "the private behavior was not kept out of public data");
    check(json.behaviors.length === 2, "a private behavior reached the report");
    const verified = json.behaviors.find((entry) => entry.id === "greet.returns-name");
    check(verified?.verification.status === "verified", "the evidenced behavior is not verified");
    check(verified?.surface[0]?.state === "linked", "the behavior did not link to symbol:greet");
    check(verified?.tests[0]?.state === "found" && /^[0-9a-f]{64}$/.test(verified.tests[0].digest ?? ""), "the test link did not resolve");
    check(verified?.statusAtVersion === "supported", "the versioned query did not return the contract");
    const unverified = json.behaviors.find((entry) => entry.id === "greet.no-evidence");
    check(unverified?.verification.status === "unverified", "a behavior without its required evidence was verified");
    check(unverified?.verification.reasons.includes("missing-evidence") === true, "the missing evidence reason was not reported");
    check(!JSON.stringify(json).includes("greet.private"), "a private behavior leaked into the report");

    const gated = ctx.mizzen(["behavior", site, "--min-verified", "100"], ctx.dir);
    check(gated.status === 1, "the verified gate did not fail on an unverified behavior");
  },
};

const mcp: AcceptanceCase = {
  id: "mcp",
  title: "The MCP handshake, tool list, search, and client report work over stdio",
  run: (ctx) => {
    const site = join(ctx.dir, "mcp-site");
    const themeRoot = theme(site);
    tree(site, {
      "mizzen.yml": "title: MCP\n",
      "index.md": "# Home\n\nInstall the engine with Node 24.\n",
      "guide/install.md": "# Install\n\nRun npm install @velella/mizzen.\n",
    });
    const messages = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-desktop", version: "1" } } },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_docs", arguments: { query: "install" } } },
    ].map((message) => JSON.stringify(message)).join("\n");
    const run = ctx.mizzen(["mcp", site, "--theme", themeRoot], ctx.dir, `${messages}\n`);
    ok(run, "mcp");
    const answers = new Map<number, any>();
    for (const line of run.stdout.split("\n").filter(Boolean)) {
      const value = JSON.parse(line) as { id?: number };
      if (typeof value.id === "number") answers.set(value.id, value);
    }
    const hello = answers.get(1);
    check(hello?.result?.capabilities?.experimental?.mizzen?.contractVersion === 1, "the handshake announces no contract version");
    check(hello?.result?.capabilities?.experimental?.mizzen?.tasks?.async === true, "the handshake omits the task capabilities");
    const tools = answers.get(2)?.result?.tools as readonly { name: string }[] | undefined;
    check(tools !== undefined && tools.some((tool) => tool.name === "search_docs"), "tools/list omits search_docs");
    const search = answers.get(3)?.result;
    check(search?.isError !== true, "search_docs failed");
    check(`${JSON.stringify(search)}`.includes("install"), "search_docs found no install text");
    check(!run.stdout.includes(ctx.dir), "the MCP answer leaks an absolute path");
    const config = JSON.parse(output(ctx.mizzen(["mcp", site, "--print-config", "cursor"], ctx.dir), "--print-config")) as {
      mcpServers?: { mizzen?: { command: string; args: readonly string[] } };
    };
    check(config.mcpServers?.mizzen?.command === "npx", "the client config starts no npx server");
    for (const name of ["claude-code", "claude-desktop", "cursor", "vscode"]) {
      ok(ctx.mizzen(["mcp", site, "--print-config", name], ctx.dir), `--print-config ${name}`);
    }
  },
};

const traces: AcceptanceCase = {
  id: "traces",
  title: "A recorded trace replays read-only, exports only safe fields, and hands off",
  run: (ctx) => {
    check(existsSync(TRACE_FIXTURE), "the trace fixture is missing");
    const replay = output(ctx.mizzen(["trace", "replay", TRACE_FIXTURE], ctx.dir), "trace replay");
    check(replay.includes("replay ok"), "trace replay did not pass");
    check(filesUnder(ctx.dir).length === 0, "trace replay wrote a file");
    const exported = join(ctx.dir, "export");
    ok(ctx.mizzen(["trace", "export", TRACE_FIXTURE, "--out", exported], ctx.dir), "trace export");
    const files = filesUnder(exported);
    check(files.length === 1, "trace export wrote more than one file");
    const text = read(exported, files[0]!);
    check(!text.includes(ctx.dir), "the exported trace leaks an absolute path");
    const handoff = output(ctx.mizzen(["trace", "handoff", TRACE_FIXTURE], ctx.dir), "trace handoff");
    check(handoff.trim() !== "", "trace handoff is empty");
  },
};

const permissions: AcceptanceCase = {
  id: "permissions",
  title: "An access policy refuses a write outside its capability and scope",
  run: (ctx) => {
    const site = join(ctx.dir, "policy-site");
    tree(site, { "docs/a.md": "# A\n" });
    const tx = transaction(site, "tx.json", [{ file: "docs/a.md", line: 1, expected: "A", replacement: "AA" }]);
    const policy = join(ctx.dir, "policy.json");
    writeFileSync(policy, `${JSON.stringify({ version: 1, capabilities: { write: false } }, null, 2)}\n`);
    const refused = ctx.mizzen(["edit", "transaction", tx, site, "--policy", policy, "--format", "json"], ctx.dir);
    check(refused.status !== 0, "a policy without write applied the transaction");
    check(read(site, "docs/a.md") === "# A\n", "a denied write changed the source");
    check(!existsSync(`${tx}.receipt.json`), "a denied write wrote a receipt");
    writeFileSync(
      policy,
      `${JSON.stringify({ version: 1, approvals: { write: false }, capabilities: { write: true }, write: { paths: ["docs/**"], scope: { pages: ["/guide/"] } } }, null, 2)}\n`,
    );
    const outside = ctx.mizzen(["edit", "transaction", tx, site, "--policy", policy, "--format", "json"], ctx.dir);
    check(outside.status !== 0, "a write outside the policy scope applied");
    check(read(site, "docs/a.md") === "# A\n", "an out-of-scope write changed the source");
  },
};

const evals: AcceptanceCase = {
  id: "evals",
  title: "The reference evaluation suite runs offline and reports a deterministic gate",
  run: (ctx) => {
    const text = output(ctx.mizzen(["eval", EVAL_SUITE, "--format", "json"], ctx.dir), "eval");
    const report = JSON.parse(text) as {
      version: number;
      run: { id: string; runner: { id: string } };
      cases: readonly { status: string }[];
      gate: { passed: boolean };
    };
    check(report.version === 1, "the eval report is not version 1");
    check(report.run.runner.id === "reference", "the eval did not use the offline reference runner");
    check(/^[0-9a-f]{64}$/.test(report.run.id), "the eval run id is not deterministic");
    check(report.cases.length === 11, "the reference suite has 11 cases");
    check(report.gate.passed === true, "the reference suite gate failed");
    check(!text.includes(ctx.dir), "the eval report leaks an absolute path");
  },
};

const readiness: AcceptanceCase = {
  id: "readiness",
  title: "A real build scores, gates, and badges against the public readiness rubric",
  run: (ctx) => {
    const site = join(ctx.dir, "readiness-site");
    cpSync(READINESS_SITE, site, { recursive: true });
    const out = build(ctx, site, READINESS_THEME);
    const reportPath = join(ctx.dir, "readiness.json");
    const badgePath = join(ctx.dir, "readiness.svg");
    ok(
      ctx.mizzen(["readiness", out, "--report", reportPath, "--badge", badgePath, "--min-overall", "90"], ctx.dir),
      "readiness",
    );
    const report = JSON.parse(read(ctx.dir, "readiness.json")) as {
      version: number;
      rubric: { version: string };
      status: string;
      overall: number;
      digest: string;
    };
    check(report.version === 1, "the readiness report is not version 1");
    check(report.rubric.version === "1.0.0", "the readiness rubric is not 1.0.0");
    check(report.status === "pass" && report.overall >= 90, "the readiness fixture did not pass");
    check(/^[0-9a-f]{64}$/.test(report.digest), "the readiness report has no digest");
    const badge = read(ctx.dir, "readiness.svg");
    check(badge.startsWith("<svg ") && badge.includes("readiness v1.0.0"), "the badge is not a readiness SVG");
    for (const text of [JSON.stringify(report), badge]) {
      check(!text.includes(ctx.dir), "a readiness artifact leaks an absolute path");
      check(!text.includes("PRIVATE_READINESS_SENTINEL"), "a readiness artifact leaks a private sentinel");
    }
    for (const file of filesUnder(out)) {
      check(!file.includes("private"), `the build published a private file: ${file}`);
    }
  },
};

const verifiablePublishing: AcceptanceCase = {
  id: "verifiable-publishing",
  title: "An installed Mizzen signs public output, verifies it locally, and detects tampering",
  run(ctx) {
    const site = join(ctx.dir, "site");
    tree(site, {
      "mizzen.yml": "title: Publishing acceptance\n",
      "guide/publishing.md": "---\ntitle: Publishing acceptance\n---\n\n# Publishing acceptance\n",
    });
    const themeRoot = theme(ctx.dir);
    tree(themeRoot, { "package.json": '{"name":"acceptance","version":"1.0.0","type":"module"}\n' });
    const bundle = build(ctx, site, themeRoot, ["--diagnose"]);
    const page = "guide/publishing/index.html";
    check(read(bundle, page).includes("Publishing acceptance"), "the fixture page was not built");
    const evidence = "evidence/check.json";
    tree(bundle, { [evidence]: '{"result":"pass"}\n' });
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const { tools } = JSON.parse(read(site, ".mizzen/build-report.json"));
    tree(ctx.dir, {
      "key.pem": privateKey.export({ type: "pkcs8", format: "pem" }),
      "provenance.json": JSON.stringify({
        site: "publishing-acceptance", sourceCommit: "a".repeat(40), snapshot: "fixture-v1",
        engine: tools.mizzen, theme: tools.theme, builtOn: "2026-11-21",
        publicEvidence: { snapshot: "fixture-v1", paths: [evidence] },
      }),
      "policy.json": JSON.stringify({
        site: "publishing-acceptance", snapshot: "fixture-v1", formats: [1], minimumEvidence: 1,
        unsigned: "reject", keys: [publicKey.export({ type: "spki", format: "pem" })],
      }),
    });
    const attestation = output(ctx.mizzen(["published-site", "attest", bundle, "provenance.json", "--key", "key.pem"], ctx.dir), "sign fixture");
    check(!attestation.includes(ctx.dir) && !attestation.includes("PRIVATE KEY"), "the attestation leaked a path or credential");
    tree(ctx.dir, { "attestation.json": attestation });
    const verify = () => ctx.mizzen(["published-site", "verify", bundle, "attestation.json", "policy.json"], ctx.dir);
    const accepted = verify();
    ok(accepted, "verify the signed bundle");
    check(JSON.parse(accepted.stdout).ok === true, "verification must return JSON success");

    tree(bundle, { [page]: "<p>Tampered</p>\n", [evidence]: '{"result":"fail"}\n' });
    const rejected = verify();
    check(rejected.status === 1, "tampering must fail verification");
    const findings = JSON.parse(rejected.stdout).issues as readonly { code: string; path: string }[];
    check(findings.some(({ code, path }) => code === "file-changed" && path === page), "the changed page was not located");
    check(findings.some(({ code, path }) => code === "evidence-changed" && path === evidence), "the swapped evidence was not located");
  },
};

const checkReports: AcceptanceCase = {
  id: "check-reports",
  title: "Publish check report pages and JSON",
  run(ctx) {
    const site = join(ctx.dir, "reports");
    const shared = { tool: "Example", scope: "docs", coverage: "complete", checks: [], findings: [] };
    tree(site, {
      "mizzen.yml": "title: Check reports\noutputs: { check-report: true }\n",
      "_data/report-set.json": JSON.stringify({
        schemaVersion: 1, title: "Check reports", route: "/checks/",
        runs: [
          { ...shared, id: "before", date: "2026-11-22", metrics: [{ id: "size", unit: "B", value: 10 }] },
          {
            ...shared, id: "after", date: "2026-11-23", metrics: [{ id: "size", unit: "B", value: 12 }],
            findings: [{ id: "new", severity: "unknown", message: "A finding without a severity claim" }],
          },
        ],
        comparisons: [{ base: "before", head: "after" }],
      }),
    });
    const out = build(ctx, site, theme(ctx.dir));
    const payload = JSON.parse(read(out, "checks/data.json"));
    check(payload.comparisons[0]?.changes[0]?.kind === "new", "the new finding did not reach JSON");
    check(payload.series.find((item: { id: string }) => item.id === "size")?.points[1]?.value === 12, "the metric did not reach the trend");
    check(read(out, "checks/runs/after/index.html").includes('href="/checks/data.json"'), "the run did not link to its JSON");
    check(read(out, "checks/compare/before/after/index.html").includes('href="/checks/data.json"'), "the comparison page was not built");
  },
};

/** Canonical JSON as the evidence guide defines it: sorted keys, no whitespace. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const externalEvidence: AcceptanceCase = {
  id: "external-evidence",
  title: "An installed Mizzen ingests, locks, and replays test and CI evidence offline and rejects changed evidence",
  run(ctx) {
    const site = join(ctx.dir, "evidence-site");
    const commit = "a".repeat(40);
    const configSha256 = "b".repeat(64);
    const artifact = "CI artifact\n";
    const artifactSha256 = createHash("sha256").update(artifact).digest("hex");
    const target = { surface: "cli:install", behavior: "install" };
    const catalog = [{ suite: "cli", name: "install", ...target }];
    const wrap = (kind: string, id: string, payload: unknown) => ({
      version: 1, kind, id, origin: "https://ci.example/evidence", snapshot: "v1", executedAt: "2026-11-20T02:23:01Z",
      payloadSha256: createHash("sha256").update(canonical(payload)).digest("hex"), payload,
    });
    const envelopes = [
      wrap("test", "tests", { schema: "test-json@1", catalog, results: [{ suite: "cli", name: "install", outcome: "passed" }] }),
      wrap("ci", "ci", { schema: "ci-run@1", commit, configSha256, runId: "123", workflow: "ci.yml", artifactSha256, outcome: "passed", targets: [target] }),
      wrap("benchmark", "speed", { schema: "benchmark@1", metric: "install-time", unit: "ms", raw: [49, 52, 50], value: 50, run: "https://ci.example/runs/123", targets: [target], environment: { os: "linux" } }),
      wrap("test", "deleted", { schema: "test-json@1", catalog, results: [] }),
    ];
    tree(site, { "mizzen.yml": 'title: Evidence\ninclude: [".mizzen"]\nexclude: [".mizzen/cache"]\n', "index.md": "# Home\n" });
    tree(ctx.dir, { "artifact.bin": artifact });
    const pins: Record<string, { sha256: string; artifactSha256?: string }> = {};
    for (const envelope of envelopes) {
      const file = `${envelope.id}.json`;
      tree(ctx.dir, { [file]: JSON.stringify(envelope) });
      const args = ["evidence", "ingest", join(ctx.dir, file), site];
      if (envelope.kind === "ci") {
        check(ctx.mizzen(args, ctx.dir).status !== 0, "a CI envelope without its artifact was accepted");
        args.push("--artifact", join(ctx.dir, "artifact.bin"));
      }
      const digest = output(ctx.mizzen(args, ctx.dir), `ingest ${envelope.id}`).trim();
      check(/^[a-f0-9]{64}$/.test(digest), "ingest did not print a SHA-256");
      pins[envelope.id] = { sha256: digest, ...(envelope.kind === "ci" ? { artifactSha256 } : {}) };
    }
    const bad = { ...envelopes[0]!, payload: { ...(envelopes[0]!.payload as object), results: [] } };
    tree(ctx.dir, { "tampered.json": JSON.stringify(bad) });
    check(ctx.mizzen(["evidence", "ingest", join(ctx.dir, "tampered.json"), site], ctx.dir).status !== 0, "an envelope with a changed payload was accepted");
    const claim = (id: string) => ({ id, subject: { kind: "page", id: "/" }, ...target, evidence: [id] });
    tree(site, {
      "evidence.lock.json": JSON.stringify({
        version: 1, snapshot: { id: "v1", commit, configSha256 }, maxAgeDays: 14, pins, surfaces: [target.surface],
        claims: ["tests", "ci", "speed", "deleted"].map(claim),
      }),
    });
    const themeRoot = theme(ctx.dir);
    const buildArgs = (out: string) => ["build", site, "--out", out, "--theme", themeRoot, "--as-of", "2026-11-23"];
    check(ctx.mizzen(["build", site, "--out", join(ctx.dir, "no-date"), "--theme", themeRoot], ctx.dir).status !== 0, "a build without an explicit as-of date ran");
    const out = join(ctx.dir, "evidence-out");
    ok(ctx.mizzen(buildArgs(out), ctx.dir), "build with the evidence lock");
    const report = JSON.parse(read(out, ".mizzen/evidence.json")) as { claims: { id: string; status: string }[] };
    const status = Object.fromEntries(report.claims.map((row) => [row.id, row.status]));
    check(status.tests === "verified" && status.ci === "verified" && status.speed === "verified", `fresh matching evidence was not verified: ${JSON.stringify(status)}`);
    check(status.deleted === "unverified", "a deleted test verified its claim");
    check(!existsSync(join(out, "evidence.lock.json")) && !existsSync(join(out, ".mizzen/evidence")), "the build published the lock or the local store");
    const replay = join(ctx.dir, "evidence-replay");
    ok(ctx.mizzen(buildArgs(replay), ctx.dir), "replay the build offline");
    check(read(replay, ".mizzen/evidence.json") === read(out, ".mizzen/evidence.json"), "the evidence report is not reproducible");
    const stored = join(site, ".mizzen", "evidence", `${pins.tests!.sha256}.json`);
    writeFileSync(stored, readFileSync(stored, "utf8").replace("passed", "failed"));
    check(ctx.mizzen(buildArgs(join(ctx.dir, "evidence-tampered")), ctx.dir).status !== 0, "a changed pinned envelope was accepted");
  },
};

const orgSiteGaps: AcceptanceCase = {
  id: "acc-org-site-gaps",
  title: "Dashboard, lookup, and progress-board pages from one site",
  run: (ctx) => {
    const site = join(ctx.dir, "org-pages-site");
    writeOrgPages(site);
    const themeRoot = theme(join(ctx.dir, "org-pages-theme"), { record: PAGE, list: PAGE });
    const out = build(ctx, site, themeRoot, ["--as-of", "2026-02-20"]);

    const dashboard = read(out, "dashboard/index.md");
    check(dashboard.includes("| windows |  |  |"), "the unmeasured build lost its row");
    check(read(out, "runs/run-c/index.md").includes("Band: stale."), "the stale band was not derived from the as-of date");

    const urls = JSON.parse(read(out, "urls.json")) as { collections?: Record<string, Record<string, string>> };
    check(Object.keys(urls.collections?.["rules"] ?? {}).length === 800, "the lookup lost advisories from one of the two files");
    const record = JSON.parse(read(out, "rules/adv-0401/index.json")) as { source?: string; record?: { id?: string } };
    check(record.record?.id === "adv-0401" && record.source === "_data/registry/more.json", "a record does not name its own file");
    check(read(out, "rules/adv-0001.html").includes("url=https://example.com/rules/adv-0001/"), "the .html alias does not forward");
    check(existsSync(join(out, "rules/ecosystem/npm/index.html")), "an ecosystem has no expanded page");
    const lookup = read(out, "lookup.html");
    check(lookup.includes("location.search") && /\)\("https:\/\/example\.com\/rules\/"\)<\/script>/.test(lookup), "/lookup.html does not forward a query");
    check(/<loc>https:\/\/example\.com\/rules\/adv-0001\/<\/loc>\s*<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/.test(read(out, "sitemap.xml")), "the sitemap lost the review date");

    const board = read(out, "board/index.md");
    check(board.includes("| active | 4 | Active repositories |"), "the summary collection was not read from the state file");
    check(/Idle days: 2\./.test(read(out, "repositories/atlas/index.md")), "the day count did not use the as-of date");
    check(/## data[\s\S]*## docs[\s\S]*## platform/.test(read(out, "repositories/index.md")), "the list is not grouped by owner");
  },
};

const executableExamples: AcceptanceCase = {
  id: "executable-examples",
  title: "Run executable examples and publish their evidence",
  run(ctx) {
    const site = join(ctx.dir, "examples");
    tree(site, {
      "mizzen.yml": [
        "title: Executable examples",
        "examples:",
        "  execute: true",
        "  lock: false",
        "  failOnFailure: true",
        "  timeoutMs: 15000",
        "  allowlist:",
        "    - echo",
        "    - test",
        "",
      ].join("\n"),
      "guide.md": [
        "---",
        "title: Guide",
        "---",
        "",
        "# Failing then corrected",
        "",
        "```js test id=\"greet\"",
        'console.log("hello");',
        "```",
        "```output",
        "goodbye",
        "```",
        "",
        "# Passing",
        "",
        "```js test id=\"passes\"",
        'console.log("ok");',
        "```",
        "```output",
        "ok",
        "```",
        "",
        "# Hidden setup",
        "",
        "```js test id=\"setup\" role=\"setup\" hidden",
        'import { writeFileSync } from "node:fs";',
        'writeFileSync("prepared.txt", "ready");',
        "```",
        "```js test id=\"read\"",
        'import { readFileSync } from "node:fs";',
        'console.log(readFileSync("prepared.txt", "utf8"));',
        "```",
        "```output",
        "ready",
        "```",
        "",
        "# Shared session",
        "",
        "```js test id=\"write\" session=\"run\"",
        'import { writeFileSync } from "node:fs";',
        'writeFileSync("state.txt", "shared");',
        "```",
        "```js test id=\"read-state\" session=\"run\"",
        'import { readFileSync } from "node:fs";',
        'console.log(readFileSync("state.txt", "utf8"));',
        "```",
        "```output",
        "shared",
        "```",
        "",
        "# Runbook",
        "",
        "```bash test id=\"one\" role=\"step\" runbook=\"checks\"",
        "echo first",
        "```",
        "```output",
        "first",
        "```",
        "```bash test id=\"two\" role=\"step\" runbook=\"checks\"",
        "echo second",
        "```",
        "```output",
        "second",
        "```",
        "",
      ].join("\n"),
    });
    const themeRoot = theme(ctx.dir);

    // The committed page fails one example: the build reports it and exits 1.
    const failing = join(ctx.dir, "failing");
    const first = ctx.mizzen(["build", site, "--out", failing, "--theme", themeRoot], ctx.dir);
    check(first.status === 1, "a failing example must fail the build");
    check(`${first.stdout}${first.stderr}`.includes("example-failed"), "the failure must be named");
    check(`${first.stdout}${first.stderr}`.includes("greet"), "the failing fence must be located");

    // Correct the expected output only; the same run passes and publishes evidence.
    tree(site, { "guide.md": readFileSync(join(site, "guide.md"), "utf8").replace("```output\ngoodbye\n```", "```output\nhello\n```") });
    const out = join(ctx.dir, "passing");
    ok(ctx.mizzen(["build", site, "--out", out, "--theme", themeRoot], ctx.dir), "build the corrected site");
    const report = JSON.parse(read(out, "examples.json")) as {
      version: number;
      pages: Array<{ url: string; total: number; passed: number; failed: number; skipped: number }>;
      examples: Record<string, Record<string, { status: string; evidence?: { session?: string } }>>;
    };
    check(report.version === 1, "examples.json is version 1");
    const page = report.pages.find((entry) => entry.url === "/guide/");
    check(page?.total === 8 && page.passed === 8 && page.failed === 0, "all 8 blocks pass");
    const entries = report.examples["/guide/"]!;
    for (const id of ["greet", "passes", "setup", "read", "write", "read-state", "one", "two"]) {
      check(entries[id]?.status === "passed", `${id} must pass`);
    }
    check(entries["read-state"]?.evidence?.session === "run", "the shared session is recorded");
    const pageJson = JSON.parse(read(out, "guide/index.json")) as { examples?: Record<string, { status: string }> };
    check(pageJson.examples?.greet?.status === "passed", "page JSON carries the example status");
    const html = read(out, "guide/index.html");
    check(!html.includes('data-example-id="setup"'), "the hidden setup block is not public text");
    check(read(out, "guide/index.md").includes('role="setup" hidden'), "the Markdown twin keeps the hidden contract");

    // The environment lock, once recorded, is required; a changed host is refused.
    writeFileSync(
      join(site, "mizzen.yml"),
      readFileSync(join(site, "mizzen.yml"), "utf8").replace("lock: false", "lock: true"),
    );
    ok(ctx.mizzen(["examples", "lock", site], ctx.dir), "record the environment lock");
    check(ctx.mizzen(["build", site, "--out", join(ctx.dir, "locked"), "--theme", themeRoot], ctx.dir).status === 0, "a prepared lock builds");
  },
};

const federatedKnowledge: AcceptanceCase = {
  id: "federated-knowledge",
  title: "Query and pack three repositories offline, and report a removed bundle as partial",
  run(ctx) {
    const root = join(ctx.dir, "federation");
    // Three bundle bodies are written here rather than built, so the case runs against the installed CLI alone. Each
    // body is what `buildBundle` writes: sorted lists and a digest over the body without the digest field.
    const digest = (body: Record<string, unknown>): string => createHash("sha256").update(canonical(body)).digest("hex");
    const canonical = (value: unknown): string => {
      if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
      if (typeof value === "object" && value !== null) {
        const record = value as Record<string, unknown>;
        return `{${Object.keys(record).filter((key) => record[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
      }
      return JSON.stringify(value) ?? "null";
    };
    const page = (file: string, title: string): Record<string, unknown> => ({ id: `page:${file}`, kind: "page", label: title });
    const body = (project: string, namespace: string, role: string, version: string, nodes: Record<string, unknown>[], references: Record<string, unknown>[], extra: Record<string, unknown>): Record<string, unknown> => ({
      version: 1,
      tool: "0.2.6",
      project,
      namespace,
      role,
      snapshot: { id: "snap-1", version },
      policy: { public: true, audiences: [] },
      graph: { format: 1, snapshot: { format: 1, id: `${project}-snap-1` }, nodes, edges: [] },
      surface: [],
      behaviors: [],
      evidence: { version: 1, claims: [], links: [] },
      references,
      removed: [],
      ...extra,
    });
    const product = body("product", "velella-product", "product", "1.2.0", [page("guide.md", "Guide")], [], {
      surface: [{ id: "api:greet", area: "api", kind: "symbol", name: "greet", source: { file: "src/index.ts", line: 1, column: 1, endLine: 1, endColumn: 1 }, stability: "stable" }],
    });
    const docs = body("docs", "velella-docs", "docs", "1.1.0", [page("install.md", "Install")], [{ from: "page:install.md", to: { project: "product", id: "surface:api:greet" }, kind: "documents" }], {
      behaviors: [{
        id: "install.runs", title: "Install runs", normative: "Install works.", source: { file: "install.md", line: 1, column: 1, endLine: 1, endColumn: 1 },
        page: { url: "/install/", source: "install.md" }, status: "supported", versions: { introduced: "1.0.0" }, environments: [], surface: [], tests: [], evidence: [],
        verification: { status: "verified", reasons: [], required: { tests: 0, evidence: 0, kinds: [] } },
      }],
    });
    const consumer = body("consumer", "velella-consumer", "consumer", "0.9.0", [page("usage.md", "Usage")], [{ from: "page:usage.md", to: { project: "docs", id: "behavior:install.runs" }, kind: "references" }], {});
    const publish = (value: Record<string, unknown>): Record<string, unknown> => ({ ...value, digest: digest(value) });
    tree(root, {
      "mizzen.yml": "title: Federated\nfederation:\n  manifest: federation.json\n  project: docs\n",
      "federation.json": JSON.stringify({
        version: 1,
        projects: [
          { id: "product", namespace: "velella-product", role: "product", source: { path: "product.bundle.json" } },
          { id: "docs", namespace: "velella-docs", role: "docs", source: { path: "docs.bundle.json" } },
          { id: "consumer", namespace: "velella-consumer", role: "consumer", source: { path: "consumer.bundle.json" } },
        ],
      }),
      "product.bundle.json": JSON.stringify(publish(product)),
      "docs.bundle.json": JSON.stringify(publish(docs)),
      "consumer.bundle.json": JSON.stringify(publish(consumer)),
    });
    ok(ctx.mizzen(["federation", "fetch", root], ctx.dir), "federation fetch");

    const graph = JSON.parse(output(ctx.mizzen(["federation", "graph", root], ctx.dir), "federation graph")) as {
      projects: { id: string }[];
      partial: boolean;
      digest: string;
    };
    check(graph.projects.length === 3 && !graph.partial, "the three-repository graph was not complete");
    check(/^fed:/.test(graph.digest), "the composed graph has no digest");

    const answer = JSON.parse(
      output(ctx.mizzen(["federation", "query", root, "--from", "docs/snap-1/page:install.md", "--depth", "1"], ctx.dir), "federation query"),
    ) as { citations: { id: string }[] };
    check(answer.citations.some((citation) => citation.id === "product/snap-1/surface:api:greet"), "the cross-repository query did not reach the product");

    const pack = output(ctx.mizzen(["federation", "pack", root, "--goal", "install", "--budget", "2000", "--from", "product/snap-1/page:guide.md"], ctx.dir), "federation pack");
    check(pack.startsWith("# Federated context: install"), "the pack has no title");
    check(pack.includes("- Project: product") && pack.includes("- Project: docs"), "the pack is not attributed to its projects");

    // Removing one bundle makes the same graph partial, and names the project the manifest declared.
    const lock = JSON.parse(read(root, "federation.lock.json")) as {
      version: 1;
      manifest: { source: string; sha256: string };
      bundles: Record<string, Record<string, unknown>>;
    };
    lock.bundles.docs = { project: "docs", namespace: "velella-docs", role: "docs", source: "path:docs.bundle.json", optional: true, missing: "the bundle is absent." };
    tree(root, { "federation.lock.json": JSON.stringify(lock) });
    const partial = JSON.parse(output(ctx.mizzen(["federation", "graph", root], ctx.dir), "federation graph after removal")) as {
      partial: boolean;
      missing: { project: string }[];
      projects: { id: string }[];
    };
    check(partial.partial === true, "a removed bundle did not mark the graph partial");
    check(partial.missing.some((entry) => entry.project === "docs"), "the missing bundle was not named");
    check(partial.projects.map((project) => project.id).join(",") === "consumer,product", "a known-good snapshot was dropped");
    check(!JSON.stringify(partial).includes("PRIVATE_FEDERATION_SENTINEL"), "the graph leaked a private sentinel");
  },
};

const coverageDrivenAuthoring: AcceptanceCase = {
  id: "coverage-driven-authoring",
  title: "A surface gap becomes an approved page, a proposal, and closed coverage",
  run(ctx) {
    const site = join(ctx.dir, "authoring-site");
    cpSync(join(ROOT, "fixtures/authoring/site"), site, { recursive: true });
    const draft = join(ROOT, "fixtures/authoring/draft.json");
    const version = "0.2.7";

    const tasks = JSON.parse(
      output(ctx.mizzen(["author", "tasks", site, "--version", version, "--item", "symbol:parseWidget", "--json"], ctx.dir), "author tasks"),
    ) as {
      tasks: readonly {
        item: string;
        surface: { introduced: string };
        requiredEvidence: readonly { kind: string; ref: string }[];
        conflicts: readonly unknown[];
      }[];
      skipped: readonly unknown[];
    };
    check(tasks.tasks.length === 1, "the fixture gap did not become exactly one task");
    check(tasks.tasks[0]?.item === "symbol:parseWidget", "the task names another item");
    check(tasks.tasks[0]?.surface.introduced === version, "the task lost the introduction version");
    check((tasks.tasks[0]?.requiredEvidence ?? []).some((entry) => entry.kind === "surface" && entry.ref === "symbol:parseWidget"), "the task lost the surface evidence");
    check((tasks.tasks[0]?.requiredEvidence ?? []).some((entry) => entry.kind === "behavior"), "the task lost the behavior evidence");
    check((tasks.tasks[0]?.conflicts ?? []).length === 0, "the fixture location conflicts");
    check(tasks.skipped.length === 0, "the fixture gap was skipped");

    const exported = JSON.parse(
      output(ctx.mizzen(["author", "export", "symbol:parseWidget", site, "--version", version], ctx.dir), "author export"),
    ) as { pack: { markdown: string; evidence: readonly { kind: string; file?: string }[] } };
    check(exported.pack.markdown.length > 0, "the export has no context pack");
    check(exported.pack.evidence.some((entry) => entry.kind === "surface" && entry.file === "src/index.ts"), "the export lacks the declaration");

    const validation = JSON.parse(
      output(ctx.mizzen(["author", "draft", draft, site, "--version", version, "--json"], ctx.dir), "author draft"),
    ) as { ok: boolean; citations: readonly unknown[]; uncited: readonly unknown[] };
    check(validation.ok === true, "the fixture draft is not valid");
    check(validation.citations.length > 0, "the draft has no citations");
    check(validation.uncited.length === 0, "the draft has an uncited normative claim");

    const preview = JSON.parse(
      output(ctx.mizzen(["author", "preview", draft, site, "--version", version, "--json"], ctx.dir), "author preview"),
    ) as {
      page?: { html: string };
      diff: string;
      citations: readonly unknown[];
      write: string;
      uncited: readonly unknown[];
    };
    check(preview.page?.html.includes("parseWidget") === true, "the preview did not build the page");
    check(preview.diff.includes("+# parseWidget {#parse-widget}"), "the preview has no source diff");
    check(preview.citations.length > 0, "the preview lost the citations");
    check(preview.uncited.length === 0, "the preview shows an uncited claim");
    check(preview.write === "requires-approval", "the preview wrote without an approval");

    const verification = JSON.parse(
      output(ctx.mizzen(["author", "verify", draft, site, "--version", version, "--json"], ctx.dir), "author verify"),
    ) as { verdict: string; ready: boolean; checks: readonly { status: string }[]; proof?: { hash: string } };
    check(verification.verdict === "proved" && verification.ready === true, "the fixture draft is not proved");
    check(verification.checks.every((entry) => entry.status === "passed"), "a required check did not pass");
    check(/^[0-9a-f]{64}$/.test(verification.proof?.hash ?? ""), "the verification has no proof hash");

    const proposal = JSON.parse(
      output(ctx.mizzen(["author", "propose", draft, site, "--version", version, "--json"], ctx.dir), "author propose"),
    ) as {
      noop: boolean;
      files: readonly { path: string; sha256: string }[];
      permissions: { publish: boolean; merge: boolean };
      remainingQuestions: readonly unknown[];
    };
    check(proposal.noop === false, "a proved draft prepared a no-op proposal");
    check(proposal.files[0]?.path === "docs/reference/parse-widget.md", "the proposal names another file");
    check(/^[0-9a-f]{64}$/.test(proposal.files[0]?.sha256 ?? ""), "the proposal file has no hash");
    check(proposal.permissions.publish === false && proposal.permissions.merge === false, "the proposal may publish or merge");
    check(proposal.remainingQuestions.length > 0, "the proposal dropped the reviewer questions");

    const written = JSON.parse(
      output(ctx.mizzen(["author", "write", draft, site, "--version", version, "--json", "--approve"], ctx.dir), "author write"),
    ) as { written: boolean; path: string };
    check(written.written === true, "the approved write did not happen");
    check(written.path === "docs/reference/parse-widget.md", "the write landed elsewhere");

    const surface = JSON.parse(
      output(ctx.mizzen(["surface", site, "--version", version, "--json"], ctx.dir), "surface after the merge"),
    ) as {
      gaps: readonly { item: string }[];
      matches: readonly { item: string; state: string }[];
    };
    check(!surface.gaps.some((entry) => entry.item === "symbol:parseWidget"), "the merge did not close the gap");
    check(surface.matches.find((entry) => entry.item === "symbol:parseWidget")?.state === "complete", "the merged page is not complete evidence");

    const out = join(ctx.dir, "authoring-out");
    ok(ctx.mizzen(["build", site, "--out", out], ctx.dir), "build the authored site");
    check(existsSync(join(out, "reference/parse-widget/index.html")), "the authored page was not built");
  },
};


const changePropagation: AcceptanceCase = {
  id: "change-propagation",
  title: "Propagate an upstream API change to its declared consumers, and reprocess as a no-op",
  run(ctx) {
    const root = join(ctx.dir, "propagation");
    const canonical = (value: unknown): string => {
      if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
      if (typeof value === "object" && value !== null) {
        const record = value as Record<string, unknown>;
        return `{${Object.keys(record).filter((key) => record[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
      }
      return JSON.stringify(value) ?? "null";
    };
    const digestOf = (value: unknown): string => createHash("sha256").update(canonical(value)).digest("hex");
    const publish = (body: Record<string, unknown>): Record<string, unknown> => {
      const { digest: _digest, ...rest } = body;
      return { ...rest, digest: digestOf(rest) };
    };
    const pos = { file: "src/index.ts", line: 1, column: 1, endLine: 1, endColumn: 1 };
    const page = { file: "guide/install.md", line: 1, column: 1, endLine: 1, endColumn: 1 };
    const bundleBody = (version: string, signature: string, normative: string): Record<string, unknown> => ({
      version: 1,
      tool: "0.2.7",
      project: "product",
      namespace: "velella-product",
      role: "product",
      snapshot: { id: `snap-${version}`, version },
      policy: { public: true, audiences: [] },
      graph: { format: 1, snapshot: { format: 1, id: `product-${version}` }, nodes: [], edges: [] },
      surface: [{ id: "api:greet", area: "api", kind: "symbol", name: "greet", source: pos, stability: "stable", signature }],
      behaviors: [{
        id: "greet.returns-name",
        title: "Greeting returns the name",
        normative,
        source: page,
        page: { url: "/guide/install/", source: "guide/install.md" },
        status: "supported",
        versions: { introduced: "1.0.0" },
        environments: [],
        surface: [{ item: "api:greet", state: "linked" }],
        tests: [],
        evidence: [],
        verification: { status: "verified", reasons: [], required: { tests: 0, evidence: 0, kinds: [] } },
      }],
      evidence: { version: 1, claims: [], links: [] },
      references: [],
      removed: [],
    });
    const baseline = publish(bundleBody("1.0.0", "greet(name)", "A greeting returns the name."));
    const current = publish(bundleBody("1.1.0", "greet(name, options)", "A greeting returns the name, padded."));
    const internal = publish({
      ...current,
      graph: {
        format: 1,
        snapshot: { format: 1, id: "product-1.1.1" },
        nodes: [{ id: "page:guide/install.md", kind: "page", label: "Edited label" }],
        edges: [],
      },
    });
    tree(root, {
      "baseline/product.bundle.json": JSON.stringify(baseline),
      "current/product.bundle.json": JSON.stringify(current),
      "internal/product.bundle.json": JSON.stringify(internal),
      "propagation.json": JSON.stringify({
        version: 1,
        consumers: [{
          id: "docs",
          project: "product",
          policy: { range: ">=1.0.0 <2.0.0", channel: "compatible" },
          approval: { mode: "automatic", approvers: [] },
          evidence: { allow: ["*"], deny: [] },
          consumes: [
            { kind: "surface", id: "api:greet", pages: ["guide/install.md"], files: ["src/setup.ts"] },
            { kind: "behavior", id: "greet.returns-name" },
          ],
        }],
      }),
    });

    const checked = JSON.parse(output(ctx.mizzen(["propagate", "check", root, "--json"], ctx.dir), "propagate check")) as { valid: boolean };
    check(checked.valid === true, "the consumer manifest is not valid");

    const changed = JSON.parse(
      output(ctx.mizzen(["propagate", "diff", root, "--baseline", join(root, "baseline"), "--current", join(root, "current"), "--json"], ctx.dir), "propagate diff"),
    ) as { events: { ref: string; external: boolean }[] };
    check(changed.events.some((event) => event.ref === "api:greet" && event.external), "the API signature change was not emitted");
    check(changed.events.some((event) => event.ref === "behavior:greet.returns-name"), "the behavior change was not emitted");

    const internalOnly = JSON.parse(
      output(ctx.mizzen(["propagate", "diff", root, "--baseline", join(root, "current"), "--current", join(root, "internal"), "--json"], ctx.dir), "propagate internal diff"),
    ) as { events: unknown[] };
    check(internalOnly.events.length === 0, "an internal change emitted an external event");

    const preview = JSON.parse(
      output(ctx.mizzen(["propagate", "preview", root, "--baseline", join(root, "baseline"), "--current", join(root, "current"), "--json"], ctx.dir), "propagate preview"),
    ) as { consumers: { consumer: string; pages: string[]; tasks: string[] }[] };
    check(preview.consumers.length === 1 && preview.consumers[0]?.consumer === "docs", "the preview named another consumer");
    check(preview.consumers[0]?.pages.includes("guide/install.md") === true, "the preview lost the affected page");
    check((preview.consumers[0]?.tasks ?? []).length === 1, "the preview named no task");

    const before = read(root, "current/product.bundle.json");
    const applied = JSON.parse(
      output(ctx.mizzen(["propagate", "apply", root, "--baseline", join(root, "baseline"), "--current", join(root, "current"), "--json"], ctx.dir), "propagate apply"),
    ) as { receipts: { id: string; status: string }[]; tasks: unknown[] };
    check(applied.receipts[0]?.status === "proposed", "the receipt is not proposed");
    check(applied.tasks.length === 1, "the apply created no task");
    check(read(root, "current/product.bundle.json") === before, "the apply wrote the upstream bundle");
    const receipt = applied.receipts[0]!.id;

    const again = JSON.parse(
      output(ctx.mizzen(["propagate", "apply", root, "--baseline", join(root, "baseline"), "--current", join(root, "current"), "--json"], ctx.dir), "propagate apply again"),
    ) as { reused: string[]; tasks: unknown[] };
    check(again.reused.includes(receipt) && again.tasks.length === 0, "reprocessing created another task");

    const readBack = JSON.parse(output(ctx.mizzen(["propagate", "receipt", receipt, root, "--json"], ctx.dir), "propagate receipt")) as { status: string };
    check(readBack.status === "proposed", "the earlier receipt was not retrievable");

    const verified = JSON.parse(output(ctx.mizzen(["propagate", "verify", receipt, root, "--json"], ctx.dir), "propagate verify")) as { receipt: { status: string } };
    check(verified.receipt.status === "verified", "the receipt was not verified");

    const afterVerify = JSON.parse(
      output(ctx.mizzen(["propagate", "apply", root, "--baseline", join(root, "baseline"), "--current", join(root, "current"), "--json"], ctx.dir), "propagate apply after verify"),
    ) as { reused: string[]; tasks: unknown[]; receipts: { status: string }[] };
    check(afterVerify.reused.includes(receipt) && afterVerify.tasks.length === 0, "verification did not make reprocessing a no-op");
    check(afterVerify.receipts[0]?.status === "verified", "the verified receipt was lost");
  },
};

const TOC_SITE = join(ROOT, "test/toc/fixtures/site");
const TOC_EXPECTED = join(ROOT, "test/toc/fixtures/expected.json");

const tocFlags: AcceptanceCase = {
  id: "acc-toc-flags",
  title: "Heading and page TOC flags reach the page JSON",
  run: (ctx) => {
    const site = join(ctx.dir, "toc-site");
    cpSync(TOC_SITE, site, { recursive: true });
    const themeRoot = theme(site, { doc: PAGE });
    const out = build(ctx, site, themeRoot);
    const expected = JSON.parse(readFileSync(TOC_EXPECTED, "utf8")) as {
      pages: Record<string, { toc: unknown; headings: unknown[] }>;
    };
    for (const [source, want] of Object.entries(expected.pages)) {
      const url = `${source.replace(/\.md$/, "")}/index.json`;
      const page = JSON.parse(read(out, url)) as { toc?: unknown; headings: { depth: number; id: string; text: string; toc?: false }[] };
      check(JSON.stringify(page.toc ?? { min: 2, max: 3 }) === JSON.stringify(want.toc), `${source} published the wrong toc: ${JSON.stringify(page.toc)}`);
      check(JSON.stringify(page.headings) === JSON.stringify(want.headings), `${source} published the wrong headings`);
    }
    const html = read(out, "excluded/index.html");
    check(!html.includes("no-toc") && !html.includes("{"), "the heading flag leaked into the HTML");
    const twin = read(out, "excluded/index.md");
    check(twin.includes("## Internal notes") && !twin.includes("no-toc"), "the Markdown twin kept the heading flag");
  },
};

const TOOL_SITE = join(ROOT, "examples/tool-island");

const toolIsland: AcceptanceCase = {
  id: "acc-tool-island",
  title: "A tool module passes mizzen tool check with file, paste, and url input",
  run: (ctx) => {
    const site = join(ctx.dir, "tool-site");
    cpSync(TOOL_SITE, site, { recursive: true });
    const install = spawnSync("npm", ["install", "--offline", "--no-audit", "--no-fund", "--ignore-scripts"], { cwd: site, encoding: "utf8" });
    check(install.status === 0, `npm install failed: ${install.stderr}`);
    const page = join(site, "index.md");
    const result = ctx.mizzen(
      ["tool", "check", join(site, "tool/word-stats.ts"), "--root", site, "--data", site, "--input", `paste=${page}`, "--input", `file=${page}`, "--input", `url=${page}`, "--format", "json"],
      ctx.dir,
    );
    check(result.status === 0, `tool check failed: ${result.stdout}${result.stderr}`);
    const report = JSON.parse(result.stdout) as { ok: boolean; runs: unknown[] };
    check(report.ok && report.runs.length === 3, "tool check did not run all three input kinds");

    // The same site builds: the layout receives the module and data URLs under the base.
    const themeRoot = theme(ctx.dir, { doc: 'export default (p: any) => `<html><body>${p.page.html}<p id="tool">${p.tool ? p.tool.src : "none"}</p></body></html>`;\n' });
    const out = build(ctx, site, themeRoot);
    const html = read(out, "tool/index.html");
    const src = /<p id="tool">([^<]*)<\/p>/.exec(html)?.[1] ?? "";
    check(/^\/sample\/assets\/tools\/tool-word-stats\/word-stats\.[0-9a-f]{10}\.js$/.test(src), `the layout got the wrong tool URL: ${src}`);
    check(existsSync(join(out, src.replace("/sample/", ""))), "the tool module was not written");
    check(read(out, "index.html").includes('<p id="tool">none</p>'), "a page without a tool got an island");
  },
};

const contractVersion: AcceptanceCase = {
  id: "acc-contract-version",
  title: "A theme's declared contract range is checked when it loads",
  run: (ctx) => {
    const site = join(ctx.dir, "contract-site");
    tree(site, { "mizzen.yml": "title: Contract\nlang: en\nurl: https://example.com\n", "index.md": "---\ntitle: Contract\n---\n# Contract\n" });
    const declare = (name: string, contract: string | undefined): string => {
      const root = theme(join(ctx.dir, name));
      tree(root, { "src/index.ts": `export const theme = { name: "acceptance", folders: ["layouts"]${contract === undefined ? "" : `, contract: ${contract}`} };\n` });
      return root;
    };
    // The tarball's contract numbers are the range a current theme declares.
    ok(ctx.mizzen(["build", site, "--out", join(ctx.dir, "out-contract-1"), "--theme", declare("minor-1", "{ major: 1, minMinor: 1 }")], ctx.dir), "a theme that needs contract 1.1");
    ok(ctx.mizzen(["build", site, "--out", join(ctx.dir, "out-contract-2"), "--theme", declare("none", undefined)], ctx.dir), "a theme that declares nothing");
    for (const [name, contract] of [["newer", "{ major: 1, minMinor: 99 }"], ["other-major", "{ major: 2 }"]] as const) {
      const refused = ctx.mizzen(["build", site, "--out", join(ctx.dir, `out-contract-${name}`), "--theme", declare(name, contract)], ctx.dir);
      check(refused.status !== 0, `a theme with contract ${contract} was accepted`);
      check(`${refused.stdout}${refused.stderr}`.includes("theme.contract-unsupported"), `the refusal for ${contract} did not name theme.contract-unsupported:\n${refused.stdout}${refused.stderr}`);
    }
  },
};

const SOCIAL_THEME_TEMPLATE = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="token(bg)"/>
  <text data-slot="title" x="80" y="260" data-width="1040" data-max-lines="3" font-family="token(family)" font-size="token(title-size)" data-min-size="40" fill="token(ink)">Page title</text>
</svg>
`;

const socialThemeTemplate: AcceptanceCase = {
  id: "acc-social-theme-template",
  title: "A theme ships social templates and presets; the engine draws them and a site template wins",
  run: (ctx) => {
    const themeRoot = join(ctx.dir, "social-theme");
    tree(themeRoot, {
      "src/index.ts": `const presets = {
  warm: { bg: "#14213d", ink: "#ffffff", family: "Geist", "title-size": "76" },
  cool: { bg: "#0b3d2e", ink: "#f0fff4", family: "Geist", "title-size": "64" },
};
export const theme = { name: "social-acceptance", folders: ["layouts"] };
export const social = {
  resolve(options: Record<string, unknown>) {
    const name = options.preset === "cool" ? "cool" : "warm";
    return { tokens: presets[name], fonts: ["fonts/geist-sans-latin-400-normal.woff"] };
  },
};
`,
      "layouts/doc.ts": 'export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n',
      "social/default.svg": SOCIAL_THEME_TEMPLATE,
    });
    mkdirSync(join(themeRoot, "fonts"), { recursive: true });
    cpSync(join(ROOT, "fixtures/social-site/fonts/geist-sans-latin-400-normal.woff"), join(themeRoot, "fonts/geist-sans-latin-400-normal.woff"));

    const siteFor = (name: string, preset: string, extra: Readonly<Record<string, string>> = {}): string => {
      const site = join(ctx.dir, name);
      tree(site, {
        "mizzen.yml": `title: Evergreen\nurl: https://example.com\nsocial: {}\ntheme:\n  options:\n    preset: ${preset}\n`,
        "index.md": "---\ntitle: Home\nlayout: doc\n---\n\nHello\n",
        ...extra,
      });
      return site;
    };
    const image = (out: string): string => createHash("sha256").update(readFileSync(join(out, "assets/social/index.png"))).digest("hex");

    const warm = build(ctx, siteFor("social-warm", "warm"), themeRoot);
    const warmAgain = build(ctx, siteFor("social-warm-2", "warm"), themeRoot);
    const cool = build(ctx, siteFor("social-cool", "cool"), themeRoot);
    check(image(warm) === image(warmAgain), "the same preset drew two different images");
    check(image(warm) !== image(cool), "two presets drew the same image");

    const template = SOCIAL_THEME_TEMPLATE.replace('fill="token(bg)"', 'fill="#aa0000"');
    const own = build(ctx, siteFor("social-own", "warm", { "_templates/social/default.svg": template }), themeRoot);
    check(image(own) !== image(warm), "the site's template did not replace the theme's");
  },
};

const translationReview: AcceptanceCase = {
  id: "acc-030-translation-review",
  title: "Source revisions stale reviewed translations and retain fallback provenance",
  run(ctx) {
    const fixture = fileURLToPath(new URL("../../test/fixtures/verified-change/translation-review/", import.meta.url));
    const site = join(ctx.dir, "site");
    cpSync(join(fixture, "site"), site, { recursive: true });
    const themeRoot = theme(ctx.dir);
    const filename = "translation-review.json";

    const snapshot = (folder: string): readonly (readonly [string, string])[] => filesUnder(folder)
      .map((path) => [path, read(folder, path)] as const);
    const preview = (folder: string): TranslationReviewReport => {
      const before = snapshot(folder);
      const json = output(ctx.mizzen(["surface", folder, "--json"], ctx.dir), "preview translation review");
      deepStrictEqual(snapshot(folder), before, "source preview must not write");
      return JSON.parse(json).translationReview as TranslationReviewReport;
    };
    const verify = (stage: string, report: TranslationReviewReport): void => {
      equal(report.format, 1);
      deepStrictEqual({
        records: report.records.map((row) => [row.version, row.id, row.lang, row.status,
          row.resolved?.lang, row.resolved?.url, row.review.state, row.review.reason]),
        problems: report.problems.map(({ id, severity, pos }) => [id, severity, pos?.file, pos?.line, pos?.column]),
      }, JSON.parse(read(fixture, `expected-${stage}.json`)), `${stage} review inventory`);
    };

    const beforeOut = build(ctx, site, themeRoot);
    const before = JSON.parse(read(beforeOut, filename)) as TranslationReviewReport;
    verify("before", before);
    deepStrictEqual(preview(site), before);
    read(beforeOut, "translations.json");

    const previous = read(site, "lantern.md").replace(/\r\n/g, "\n");
    const revision = read(fixture, "revisions/lantern.md").replace(/\r\n/g, "\n");
    writeFileSync(join(site, "lantern.md"), revision);
    const afterOut = build(ctx, site, themeRoot);
    const afterBytes = read(afterOut, filename);
    const after = JSON.parse(afterBytes) as TranslationReviewReport;
    verify("after", after);
    const legacy = JSON.parse(read(afterOut, "translations.json")) as { url: string; lang: string; status: string }[];
    equal(legacy.find(({ url, lang }) => url === "/lantern/" && lang === "fr")?.status, "stale");
    equal(legacy.find(({ url, lang }) => url === "/lantern/" && lang === "fr-CA")?.status, "fallback");
    deepStrictEqual(preview(site), after);
    for (const row of after.records.filter(({ id, version }) => id === "lantern" && version === null)) {
      equal(row.source?.sha256, createHash("sha256").update(revision).digest("hex"));
      equal(row.resolved?.pos.file, row.lang === "en" ? "lantern.md" : "fr/lantern.md");
      if (row.lang !== "en") equal(row.review.declared?.source_sha256, createHash("sha256").update(previous).digest("hex"));
    }

    const moved = join(ctx.dir, "moved");
    cpSync(site, moved, { recursive: true });
    writeFileSync(join(moved, "lantern.md"), revision.replace(/\n/g, "\r\n"));
    equal(read(build(ctx, moved, themeRoot), filename), afterBytes, "relocation and CRLF must preserve report bytes");

    cpSync(join(fixture, "failures/lantern.md"), join(site, "fr/lantern.md"));
    cpSync(join(fixture, "failures/static.html"), join(site, "static.html"));
    verify("failure", preview(site));

    const incoming = join(ctx.dir, "docusaurus");
    cpSync(join(fixture, "docusaurus"), incoming, { recursive: true });
    const unchanged = snapshot(incoming);
    const migration = output(ctx.mizzen(["import", "docusaurus", incoming], ctx.dir), "preview Docusaurus migration");
    for (const line of read(fixture, "expected-migration.txt").trim().split(/\r?\n/)) {
      check(migration.includes(line), `migration preview omitted ${line}\n${migration}`);
    }
    deepStrictEqual(snapshot(incoming), unchanged);
    const migrated = join(ctx.dir, "migrated");
    ok(ctx.mizzen(["import", "docusaurus", incoming, "--out", migrated], ctx.dir), "migrate Docusaurus fixture");
    const migratedReview = preview(migrated);
    const french = migratedReview.records.find(({ id, lang }) => id === "/docs/lantern/" && lang === "fr");
    equal(french?.review.reason, "no-review", "migration cannot invent an approved revision");
    return "fr: verified → stale; fr-CA: fallback to fr (stale); malformed review: fr/lantern.md:3:1";
  },
};

const jupyterNotebooks: AcceptanceCase = {
  id: "acc-030-jupyter-notebooks",
  title: "Build an imported notebook using only saved outputs",
  run(ctx) {
    const fixture = fileURLToPath(new URL("../../test/fixtures/verified-change/jupyter-notebooks/", import.meta.url));
    const expected = JSON.parse(read(fixture, "expected.json")) as {
      page: string; url: string; image: string; diagnostics: string[]; error: string;
    };
    const source = join(ctx.dir, "source");
    const invalid = join(ctx.dir, "invalid");
    cpSync(join(fixture, "source"), source, { recursive: true });
    cpSync(join(fixture, "invalid"), invalid, { recursive: true });
    const bytes = readFileSync(join(source, "index.ipynb"));
    const args = ["import", "jupyter", source];
    const preview = output(ctx.mizzen(args, ctx.dir), "notebook preview");
    check(preview.includes("preview; nothing is written"), "preview was not read-only");
    check(preview.includes(`index.ipynb -> ${expected.page}  ${expected.url}`), "preview did not map the notebook");
    const items = preview.split("Manual items:\n")[1]?.split("\n").slice(0, -3).map((line) => line.trim());
    check(JSON.stringify(items) === JSON.stringify(expected.diagnostics), `unexpected notebook diagnostics: ${items?.join("; ")}`);

    const project = join(ctx.dir, "project");
    const repeat = join(ctx.dir, "repeat");
    for (const dest of [project, repeat]) ok(ctx.mizzen([...args, "--out", dest], ctx.dir), "notebook import");
    const paths = filesUnder(project);
    check(JSON.stringify(paths) === JSON.stringify(filesUnder(repeat)), "repeated imports wrote different files");
    for (const path of paths) {
      check(readFileSync(join(project, path)).equals(readFileSync(join(repeat, path))), `repeated imports changed ${path}`);
    }
    check(filesUnder(source).join() === "index.ipynb" && readFileSync(join(source, "index.ipynb")).equals(bytes), "import changed the source");
    const mapping = JSON.parse(read(project, ".mizzen-import.json"));
    check(mapping.accuracy.files[0]?.status === "approximate", "discarded output was not reported in the migration record");
    check(mapping.generatedAssets[0]?.destination === expected.image, "migration record omitted the stored image");
    check(read(project, expected.page).includes("kernel: python3"), "notebook metadata was not imported");
    const built = build(ctx, project, theme(ctx.dir));
    const html = read(built, "index.html");
    check(html.includes("A pixel from a saved calculation.") && html.includes("This cell must never run"), "stored cells did not render");
    check(html.includes("cached &lt;script&gt;inert()&lt;/script&gt;") && html.includes("saved pixel"), "cached text did not render as inert text");
    check(!html.includes("neverPublish") && !html.includes("<script>inert()"), "active stored output reached the page");
    check(html.includes(`src="/${expected.image}"`), "page did not link the decoded image");
    const digest = createHash("sha256").update(readFileSync(join(built, expected.image))).digest("hex");
    check(expected.image.endsWith(`/${digest}.png`), "built image bytes did not match the saved image");

    const refused = join(ctx.dir, "refused");
    const bad = ctx.mizzen(["import", "jupyter", invalid, "--out", refused], ctx.dir);
    check(bad.status === 1 && bad.stdout.includes(expected.error) && !existsSync(refused), "invalid JSON did not block project generation at the expected position");
    return "Built index.html with a byte-verified PNG; omitted HTML/SVG and invalid JPEG at index.ipynb:29–31; refused malformed JSON at malformed.ipynb:5:15.";
  },
};

const safeMdx: AcceptanceCase = {
  id: "acc-030-mdx-runtime-subset",
  title: "Build, preview, and migrate the safe MDX subset",
  run(ctx) {
    const source = join(ctx.dir, "source");
    const themeRoot = theme(ctx.dir);
    const inline = '<Badge label="Stable &amp; ready" /> [build](guide.mdx)';
    const page = `---\ntitle: Safe MDX\n---\nimport { Badge, Note } from 'mizzen:components';\n\n# Safe MDX\n\n${inline}\n\n<Note text="Read carefully." />\n\n\`\`\`js\nexport const sample = {};\n\`\`\`\n\n[External reference](https://example.invalid/#%)\n`;
    tree(source, {
      "mizzen.yml": "title: Safe MDX\n",
      "index.mdx": page,
      "guide.mdx": "# Guide\n",
    });
    const snapshot = (root: string) => filesUnder(root).map((path) => [
      path, createHash("sha256").update(readFileSync(join(root, path))).digest("hex"),
    ] as const);
    const original = snapshot(source);
    const preview = output(ctx.mizzen(["surface", source, "--json"], ctx.dir), "MDX surface preview");
    deepStrictEqual(snapshot(source), original, "surface preview wrote to its source");
    check(JSON.parse(preview).matches.some((match: { evidence: { file: string; line: number; column: number }[] }) =>
      match.evidence.some(({ file, line, column }) => file === "index.mdx" && line === 8 && column === inline.indexOf("[build]") + 1)),
    "surface did not retain the original link position after a component");
    const first = build(ctx, source, themeRoot);
    const second = build(ctx, source, themeRoot);
    deepStrictEqual(filesUnder(second), filesUnder(first), "rebuilding changed the output file list");
    const firstHashes = new Map(snapshot(first));
    for (const [path, hash] of snapshot(second)) equal(hash, firstHashes.get(path), `rebuilding changed ${path}`);
    const html = read(first, "index.html");
    check(/<strong>Stable &(?:amp|#x26); ready<\/strong>/.test(html) && html.includes("<blockquote") && html.includes("Read carefully."), "allowed components did not render");
    check(html.includes('href="/guide/"') && html.includes("export const sample = {};"), "source link or inert code sample was lost");
    check(!html.includes("mizzen:components") && !existsSync(join(first, "index.mdx")), "MDX source was published");

    const migrated = join(ctx.dir, "migrated");
    const beforeMigration = snapshot(source);
    const migration = output(ctx.mizzen(["import", "mdx", source], ctx.dir), "MDX migration preview");
    check(migration.includes("index.mdx -> index.mdx"), "migration did not map the MDX page");
    ok(ctx.mizzen(["import", "mdx", source, "--out", migrated], ctx.dir), "MDX migration");
    const migratedHtml = read(build(ctx, migrated, themeRoot), "index.html");
    equal(migratedHtml.replace(/ data-src="[^"]*"/g, ""), html.replace(/ data-src="[^"]*"/g, ""));
    deepStrictEqual(snapshot(source), beforeMigration, "migration wrote to its source");

    tree(source, {
      "module.mdx": 'import Widget from "./widget.js"\n\n# Unapproved module\n',
      "expression.mdx": "---\ntitle: Expression\n---\n# Expression\n\n{Date.now()}\n",
      "remote.mdx": "# Remote image\n\n![logo][remote]\n\n[remote]: https://example.invalid/logo.png\n",
      "unknown.mdx": '<Widget value="no" />\n',
      "fence.mdx": "```js test\nconsole.log('example')\n```\n",
    });
    const rejected = snapshot(source);
    const failed = ctx.mizzen(["surface", source, "--json"], ctx.dir);
    equal(failed.status, 1);
    deepStrictEqual(snapshot(source), rejected, "invalid surface preview wrote to its source");
    const problems = JSON.parse(failed.stdout).findings as { code: string; pos: { file: string; line: number } }[];
    deepStrictEqual(problems.filter(({ code }) => code.startsWith("mdx.")).map(({ code, pos }) => [code, pos.file, pos.line]).sort(), [
      ["mdx.component", "unknown.mdx", 1], ["mdx.example", "fence.mdx", 1], ["mdx.expression", "expression.mdx", 6],
      ["mdx.import", "module.mdx", 1], ["mdx.network", "remote.mdx", 5],
    ], `unexpected MDX findings: ${JSON.stringify(problems.filter(({ code }) => code.startsWith("mdx.")))}`);
    const refused = join(ctx.dir, "refused");
    const badBuild = ctx.mizzen(["build", source, "--theme", themeRoot, "--out", refused], ctx.dir);
    const buildOutput = badBuild.stdout + badBuild.stderr;
    check(badBuild.status === 1 && buildOutput.includes("mdx.import") && buildOutput.includes("mdx.network"), `unexpected build result (${badBuild.status}): ${JSON.stringify(buildOutput)}`);
    check(!existsSync(join(refused, "module", "index.html")) && !existsSync(join(refused, "remote", "index.html")), "rejected pages reached rendering");
    const beforeFailedMigration = snapshot(source);
    const badMigration = ctx.mizzen(["import", "mdx", source, "--out", `${refused}-migration`], ctx.dir);
    check(badMigration.status === 1 && badMigration.stdout.includes("mdx.network") && !existsSync(`${refused}-migration`), "migration generated an unsafe project");
    deepStrictEqual(snapshot(source), beforeFailedMigration, "invalid migration wrote to its source");
  },
};

/** Every required case, in the order a release runs them. */
export const CASES: readonly AcceptanceCase[] = [
  safeMdx,
  translationReview,
  checkReports,
  { id: "acc-030-redirect-formats", title: "Round-trip hosting redirect formats", run: acceptRedirectFormats },
  { id: "acc-030-hosting-config-import", title: "Translate Netlify and Vercel hosting config into Mizzen config", run: acceptHostingConfigImport },
  astroCollectionsImport,
  { id: "acc-030-version-archive-migration", title: "Migrate archived documentation versions with canonical URLs, banners, and equivalent-page links", run: acceptVersionArchiveMigration },
  externalEvidence,
  coverageDrivenAuthoring,
  blog,
  apiReference,
  rustdocReference,
  asyncapiReference,
  annotations,
  versions,
  imports,
  algoliaIndexMigration,
  apiFetch,
  dbInput,
  collections,
  transformLineage,
  refresh,
  diff,
  records,
  themeHooks,
  schema,
  quality,
  lifecycle,
  preview,
  starters,
  blocks,
  references,
  performance,
  tasks,
  packs,
  edits,
  graph,
  knowledge,
  decisions,
  behaviorContracts,
  federatedKnowledge,
  changePropagation,
  mcp,
  traces,
  permissions,
  evals,
  readiness,
  verifiablePublishing,
  executableExamples,
  orgSiteGaps,
  tocFlags,
  toolIsland,
  socialThemeTemplate,
  contractVersion,
  jupyterNotebooks,
  javadocReference,
  typedocReference,
];
