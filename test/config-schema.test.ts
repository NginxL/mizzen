import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createRequire } from "node:module";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";

type Schema = { properties?: Record<string, Schema>; $defs?: Record<string, Schema>; $ref?: string; [key: string]: unknown };

const schema = JSON.parse(readFileSync(new URL("../schema/config.schema.json", import.meta.url), "utf8")) as Schema;
const contract = readFileSync(new URL("../src/contracts/config.ts", import.meta.url), "utf8");

// ajv is CommonJS: its default export is the class at run time, but its types name it.
const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const ajv = new Ajv2020({ strict: true, allErrors: true });
const validate = ajv.compile(schema);

/** The property names of `interface <name>` in the config contract. */
function contractKeys(name: string): string[] {
  const body = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(contract)?.[1];
  assert.ok(body, `interface ${name} is in the contract`);
  return [...body.matchAll(/^ {2}readonly (\w+)\??:/gm)].map((m) => m[1]!);
}

const sorted = (keys: Iterable<string>) => [...keys].sort();

test("the schema is JSON Schema draft 2020-12 and closed", () => {
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.additionalProperties, false);
});

test("every key of SiteConfig is in the schema and vice versa, at every level", () => {
  const defs = schema.$defs!;
  assert.deepEqual(sorted(Object.keys(schema.properties!)), sorted(contractKeys("SiteConfig")));
  assert.deepEqual(sorted(Object.keys(defs.language!.properties!)), sorted(contractKeys("LanguageConfig")));
  assert.deepEqual(sorted(Object.keys(defs.defaultsEntry!.properties!)), sorted(contractKeys("DefaultsEntry")));
  // `sources` is the loader's reading of a `source` written as a list; the schema has one key, `source`, for both forms.
  assert.deepEqual(
    sorted([...Object.keys(defs.collection!.properties!), "sources"]),
    sorted(contractKeys("CollectionConfig")),
  );
  assert.deepEqual(sorted(Object.keys(schema.properties!.repository!.properties!)), sorted(contractKeys("RepositoryConfig")));
  assert.deepEqual(sorted(Object.keys(schema.properties!.theme!.properties!)), sorted(contractKeys("ThemeConfig")));
  assert.deepEqual(sorted(Object.keys(schema.properties!.api!.properties!)), sorted(contractKeys("ApiConfig")));
  assert.deepEqual(sorted(Object.keys(defs.apiCollection!.properties!)), sorted(contractKeys("ApiCollectionConfig")));
  assert.deepEqual(sorted(Object.keys(defs.qualityRule!.properties!)), sorted(contractKeys("QualityRule")));
  const search = (schema.properties!.search as { oneOf: Schema[] }).oneOf.find((s) => s.properties)!;
  assert.deepEqual(sorted(Object.keys(search.properties!)), sorted(contractKeys("SearchConfig")));
});

test("every property has a description", () => {
  const missing: string[] = [];
  const walk = (node: unknown, path: string): void => {
    if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${path}[${i}]`));
    if (node === null || typeof node !== "object") return;
    const props = (node as Schema).properties;
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (typeof (value as Schema).description !== "string" || (value as Schema).description === "") missing.push(`${path}.${key}`);
      }
    }
    for (const [key, value] of Object.entries(node)) walk(value, `${path}.${key}`);
  };
  walk(schema, "#");
  assert.deepEqual(missing, []);
});

test("the defaults in the schema match the documented SiteConfig defaults", () => {
  const p = schema.properties!;
  const defaults = Object.fromEntries(Object.entries(p).filter(([, v]) => "default" in v).map(([k, v]) => [k, v.default]));
  assert.deepEqual(defaults, {
    base: "",
    lang: "en",
    languages: [],
    source: ".",
    include: [],
    exclude: [],
    navigation: "_data/navigation.yml",
    collections: {},
    feeds: {},
    calendars: {},
    defaults: [],
    search: {},
    redirects: {},
    outputs: {},
  });
  assert.equal(p.repository!.properties!.branch!.default, "main");
  assert.equal(p.repository!.properties!.dir!.default, "");
  const search = (p.search as { oneOf: Schema[] }).oneOf.find((s) => s.properties)!;
  assert.equal(search.properties!.text!.default, 300);
  // Documented in the contract's doc comments, so the two cannot drift.
  for (const text of ['Default `en`', 'Default `.`', 'Default `_data/navigation.yml`', 'Default `main`', 'Default `300`']) {
    assert.ok(contract.includes(text), text);
  }
});

test("valid configs pass", () => {
  const valid: unknown[] = [
    {},
    { title: "Example", base: "/example", url: "https://example.github.io", lang: "fa", dir: "rtl" },
    { languages: [{ code: "fa", name: "فارسی", prefix: "/fa" }, { code: "en", name: "English", prefix: "" }] },
    { source: "docs", include: [".well-known"], exclude: ["drafts"], navigation: "nav.yml" },
    { collections: {} },
    { collections: { components: { source: "_data/components.yml" } } },
    { collections: { components: { source: "_data/components.yml", json: { fields: ["title", "status"] } } } },
    { api: { collections: {} } },
    { api: { version: "v2", collections: { packages: { fields: ["name"], id: "key" } } } },
    {
      quality: {
        rules: [{ kind: "completeness", collection: "items", fields: ["author"], where: { status: "stable" }, severity: "error" }],
        exceptions: [{ rule: "completeness", record: "b", field: "author", reason: "Not written yet", until: "2026-12-31" }],
        policy: { completeness: "error", coverage: "warning", count: "warning" },
      },
    },
    {
      quality: {
        rules: [{ kind: "freshness", collection: "items", field: "updated", maxAgeDays: 30 }],
        policy: { threshold: "error", outlier: "warning", freshness: "error" },
      },
    },
    { feeds: {} },
    { calendars: {} },
    { calendars: { eol: { collection: "runtimes", events: [{ name: "eol", field: "eol" }] } } },
    { calendars: { eol: { collection: "runtimes", where: { lts: true }, events: [{ name: "eol", field: "eol", end: "extendedEnd", title: "{name} ends" }], reminders: ["30d", "7d"], groupBy: "vendor", limit: 20 } } },
    { feeds: { posts: { collection: "posts", date: "published" } } },
    { feeds: { posts: { collection: "posts", date: "published", where: { status: "stable" }, limit: 10, title: "Posts", formats: ["atom", "rss", "json"], idField: "version", fields: ["version"] } } },
    { feeds: { ending: { collection: "posts", date: "published", window: { days: 30 } } } },
    { feeds: { today: { collection: "posts", date: "published", window: { days: 0 } } } },
    {
      collections: {
        components: {
          source: "_data/components.yml",
          id: "slug",
          template: "_templates/component.md",
          permalink: "/components/{slug}/",
          schema: "schemas/components.json",
        },
        "release-notes": { source: "_data/release-notes.csv" },
      },
    },
    { defaults: [{ path: "", values: { layout: "doc" } }, { path: "guide", values: {} }] },
    { repository: { url: "https://github.com/example/example" } },
    { repository: { url: "https://github.com/example/example", branch: "dev", dir: "docs" } },
    { theme: { name: "./my-theme", options: { anything: { goes: [1, 2] } } } },
    { search: false },
    { search: {} },
    { search: { text: 120 } },
    { redirects: { "/old/": "/new/", "/gone/": "https://example.com/" } },
    { outputs: { twins: false, llms: true } },
    { examples: { failOnFailure: true, pinned: false } },
    { examples: { execute: true, timeoutMs: 5000, memoryMb: 64, network: "deny", typeCheck: false, allowlist: ["echo"] } },
  ];
  for (const config of valid) assert.equal(validate(config), true, `${JSON.stringify(config)}: ${ajv.errorsText(validate.errors)}`);
});

test("invalid configs fail", () => {
  const invalid: Array<[string, unknown]> = [
    ["an unknown top-level key", { titel: "Typo" }],
    ["a key of the old config file", { baseurl: "/x" }],
    ["title not a string", { title: 3 }],
    ["url with a path", { url: "https://example.com/docs" }],
    ["url with a trailing slash", { url: "https://example.com/" }],
    ["url without a scheme", { url: "example.com" }],
    ["base without a leading slash", { base: "example" }],
    ["base with a trailing slash", { base: "/example/" }],
    ["base of only a slash", { base: "/" }],
    ["dir other than ltr or rtl", { dir: "auto" }],
    ["languages not a list", { languages: { code: "fa" } }],
    ["a language without a prefix", { languages: [{ code: "fa", name: "فارسی" }] }],
    ["a language with an extra key", { languages: [{ code: "fa", name: "فارسی", prefix: "/fa", rtl: true }] }],
    ["include not a list of strings", { include: [1] }],
    ["an empty source", { source: "" }],
    ["a defaults entry without values", { defaults: [{ path: "" }] }],
    ["defaults entry with a scope", { defaults: [{ scope: { path: "" }, values: {} }] }],
    ["collections not a map", { collections: [] }],
    ["a collection without a source", { collections: { components: { id: "slug" } } }],
    ["a collection with an unknown key", { collections: { components: { source: "_data/c.yml", sources: [] } } }],
    ["a collection name with a capital", { collections: { Components: { source: "_data/c.yml" } } }],
    ["a collection name with an underscore", { collections: { part_list: { source: "_data/c.yml" } } }],
    ["a collection with an unknown json key", { collections: { c: { source: "_data/c.yml", json: { field: [] } } } }],
    ["api without collections", { api: {} }],
    ["an api collection without fields", { api: { collections: { c: {} } } }],
    ["an api version that is not vN", { api: { version: "1", collections: {} } }],
    ["an api collection with an unknown key", { api: { collections: { c: { fields: ["a"], extra: 1 } } } }],
    ["feeds not a map", { feeds: [] }],
    ["calendars not a map", { calendars: [] }],
    ["a calendar without events", { calendars: { eol: { collection: "runtimes" } } }],
    ["a calendar with an empty events list", { calendars: { eol: { collection: "runtimes", events: [] } } }],
    ["a calendar without a collection", { calendars: { eol: { events: [{ name: "eol", field: "eol" }] } } }],
    ["a calendar with an unknown key", { calendars: { eol: { collection: "runtimes", events: [{ name: "eol", field: "eol" }], sort: "date" } } }],
    ["an event without a field", { calendars: { eol: { collection: "runtimes", events: [{ name: "eol" }] } } }],
    ["a reminder that is not whole days", { calendars: { eol: { collection: "runtimes", events: [{ name: "eol", field: "eol" }], reminders: ["12h"] } } }],
    ["a calendar name with a capital", { calendars: { Eol: { collection: "runtimes", events: [{ name: "eol", field: "eol" }] } } }],
    ["a feed without a collection", { feeds: { posts: { date: "published" } } }],
    ["a feed without a date", { feeds: { posts: { collection: "posts" } } }],
    ["a feed with an unknown key", { feeds: { posts: { collection: "posts", date: "published", sort: "date" } } }],
    ["a feed with an unknown format", { feeds: { posts: { collection: "posts", date: "published", formats: ["xml"] } } }],
    ["a feed with a zero limit", { feeds: { posts: { collection: "posts", date: "published", limit: 0 } } }],
    ["a feed name with a capital", { feeds: { Posts: { collection: "posts", date: "published" } } }],
    ["a window without days", { feeds: { posts: { collection: "posts", date: "published", window: {} } } }],
    ["a window with a negative day count", { feeds: { posts: { collection: "posts", date: "published", window: { days: -1 } } } }],
    ["a window with an unknown key", { feeds: { posts: { collection: "posts", date: "published", window: { days: 7, from: "2026-01-01" } } } }],
    ["a permalink without a leading slash", { collections: { c: { source: "_data/c.yml", permalink: "c/{id}/" } } }],
    ["repository without a url", { repository: { branch: "main" } }],
    ["repository with an unknown key", { repository: { url: "https://github.com/e/e", source_dir: "docs" } }],
    ["theme with an unknown key", { theme: { color: "red" } }],
    ["theme options not an object", { theme: { options: [] } }],
    ["search true", { search: true }],
    ["search with an unknown key", { search: { depth: 2 } }],
    ["search text negative", { search: { text: -1 } }],
    ["search text not an integer", { search: { text: 1.5 } }],
    ["a redirect key without a leading slash", { redirects: { old: "/new/" } }],
    ["a redirect to a plain http URL", { redirects: { "/old/": "http://example.com/" } }],
    ["a redirect to a relative path", { redirects: { "/old/": "new/" } }],
    ["outputs with a non-boolean", { outputs: { twins: "off" } }],
    ["a freshness rule with a zero maxAgeDays", { quality: { rules: [{ kind: "freshness", collection: "items", field: "updated", maxAgeDays: 0 }] } }],
    ["a freshness rule with an empty field", { quality: { rules: [{ kind: "freshness", collection: "items", field: "", maxAgeDays: 30 }] } }],
    ["a rule severity other than warning or error", { quality: { rules: [{ kind: "completeness", collection: "items", severity: "warn" }] } }],
    ["an example network policy other than deny or allow", { examples: { network: "maybe" } }],
    ["an example timeout of zero", { examples: { timeoutMs: 0 } }],
    ["an example memory limit below zero", { examples: { memoryMb: -1 } }],
    ["an example allowlist with an empty command", { examples: { allowlist: [""] } }],
    ["an example key that does not exist", { examples: { runner: "node" } }],
    ["the whole config a list", []],
  ];
  for (const [name, config] of invalid) assert.equal(validate(config), false, name);
});
