import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ADVISORIES, write } from "../../fixtures/org-pages/generate.ts";
import { build } from "../../src/pipeline/build.ts";

const THEME = fileURLToPath(new URL("../../../lateen", import.meta.url));

let parent: string;
let site: string;
let out: string;
/** Every connection the build tried to open; a build must make none. */
const connections: string[] = [];
const realConnect = net.Socket.prototype.connect;
const realFetch = globalThis.fetch;

const read = (path: string, dir: string = out): string => readFileSync(join(dir, path), "utf8");
const json = (path: string, dir: string = out): any => JSON.parse(read(path, dir));

before(async () => {
  parent = mkdtempSync(join(tmpdir(), "org-pages-"));
  site = join(parent, "site");
  out = join(parent, "out");
  write(site);
  // Any attempt to reach a network is recorded and refused, so a build that fetched would fail here.
  (net.Socket.prototype as { connect: unknown }).connect = function (this: net.Socket, ...args: unknown[]): never {
    connections.push(String(args[0] === undefined ? "" : JSON.stringify(args[0])));
    throw new Error("the org-pages build opened a connection");
  };
  globalThis.fetch = (async (input: unknown): Promise<never> => {
    connections.push(String(input));
    throw new Error("the org-pages build called fetch");
  }) as typeof fetch;
  const result = await build({ root: site, out, themeRoot: THEME, defaultLayout: "doc", asOf: "2026-02-20" });
  const errors = result.diagnostics.filter((finding) => finding.severity === "error");
  assert.deepEqual(errors, []);
});

after(() => {
  net.Socket.prototype.connect = realConnect;
  globalThis.fetch = realFetch;
  rmSync(parent, { recursive: true, force: true });
});

test("the build makes no network request", () => {
  assert.deepEqual(connections, []);
});

test("dashboard: nested arrays become tables, and a number that was never measured leaves an empty cell", () => {
  const page = read("dashboard/index.md");
  assert.match(page, /\| linux \| 312 \| 4 \|/);
  assert.match(page, /\| docs \| 0 \| 41 \|/);
  assert.match(page, /\| windows \|  \|  \|/, "the unmeasured build keeps its row and shows no number");
  assert.match(page, /\| run-c \| 2025-12-15 \| 190 \|  \|/, "a run with no coverage keeps its row");
  assert.ok(page.indexOf("run-c") < page.indexOf("run-b") && page.indexOf("run-b") < page.indexOf("run-a"), "runs sort by date");
});

test("dashboard: the stale band is derived from the run date and the as-of date", () => {
  const band = (id: string): string => /Band: (\w+)\./.exec(read(`runs/${id}/index.md`))![1]!;
  assert.equal(band("run-a"), "fresh");
  assert.equal(band("run-b"), "aging");
  assert.equal(band("run-c"), "stale");
});

test("lookup: 800 records from two files, each with a page, a JSON file, and a .html alias", () => {
  const urls = json("urls.json") as { collections?: Record<string, Record<string, string>> };
  const ids = Object.keys(urls.collections?.["rules"] ?? {});
  assert.equal(ids.length, ADVISORIES);
  for (const id of ["adv-0001", "adv-0400", "adv-0401", "adv-0800"]) {
    assert.ok(existsSync(join(out, `rules/${id}/index.html`)), `${id} has a page`);
    assert.equal(json(`rules/${id}/index.json`).record.id, id, `${id} has JSON`);
    assert.match(read(`rules/${id}.html`), new RegExp(`url=https://example.com/rules/${id}/`), `${id}.html forwards to the page`);
  }
  assert.equal(json("rules/adv-0001/index.json").record.fields.reviewed.length, 10);
  assert.equal(json("rules/adv-0001/index.json").source, "_data/registry/npm.json", "a record names its own file");
  assert.equal(json("rules/adv-0401/index.json").source, "_data/registry/more.json");
});

test("lookup: search filters cover ecosystem, event, and severity", () => {
  const facets = json("search-facets.json").filters as Record<string, Record<string, number>>;
  for (const field of ["ecosystem", "event", "severity"]) {
    const total = Object.values(facets[field]!).reduce((sum, count) => sum + count, 0);
    assert.equal(total, ADVISORIES, `${field} counts every advisory`);
  }
});

test("lookup: every ecosystem has an expanded page whose records are plain links", () => {
  const facets = json("search-facets.json").filters.ecosystem as Record<string, number>;
  for (const [ecosystem, count] of Object.entries(facets)) {
    const first = read(`rules/ecosystem/${ecosystem}/index.html`);
    assert.ok((first.match(/href="\/rules\/adv-\d{4}\/"/g) ?? []).length > 0, `${ecosystem} lists its records as links`);
    assert.ok(count > 100, "an ecosystem spans several pages");
    assert.ok(existsSync(join(out, `rules/ecosystem/${ecosystem}/page/2/index.html`)), `${ecosystem} has a second page`);
  }
});

test("lookup: the sitemap's lastmod is the record's review date", () => {
  const record = json("rules/adv-0001/index.json").record.fields as { reviewed: string };
  const sitemap = read("sitemap.xml");
  assert.ok(sitemap.includes(`<loc>https://example.com/rules/adv-0001/</loc>\n    <lastmod>${record.reviewed}</lastmod>`));
});

test("lookup: /lookup.html forwards its query and fragment to the list page", () => {
  const page = read("lookup.html");
  assert.match(page, /url=https:\/\/example\.com\/rules\//);
  assert.match(page, /location\.search/);
  assert.match(page, /location\.hash/);
});

test("progress board: one state file is three collections", () => {
  const urls = json("urls.json") as { collections?: Record<string, unknown> };
  assert.ok(urls.collections !== undefined);
  const board = read("board/index.md");
  assert.match(board, /\| active \| 4 \| Active repositories \|/);
  assert.match(board, /\| platform \| Platform team \| Dana Rivers \|/);
  assert.match(board, /\| atlas \| platform \| active \| 2026-02-18 \| 12 \|/);
});

test("progress board: the list is grouped by owner", () => {
  const list = read("repositories/index.md");
  const owners = [...list.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
  assert.deepEqual(owners, ["data", "docs", "platform"]);
  assert.ok(list.indexOf("atlas") > list.indexOf("## platform"));
});

test("progress board: day counts move with --as-of", async () => {
  const later = join(parent, "later");
  await build({ root: site, out: later, themeRoot: THEME, defaultLayout: "doc", asOf: "2027-01-01" });
  const idle = (dir: string): string => /Idle days: (-?\d+)\./.exec(read("repositories/atlas/index.md", dir))![1]!;
  assert.equal(idle(out), "2", "2026-02-18 to 2026-02-20");
  assert.equal(idle(later), "317", "2026-02-18 to 2027-01-01");
  const band = (dir: string): string => /Band: (\w+)\./.exec(read("runs/run-a/index.md", dir))![1]!;
  assert.equal(band(out), "fresh");
  assert.equal(band(later), "stale", "a later as-of day makes the same run stale");
  assert.deepEqual(connections, []);
});
