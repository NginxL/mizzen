import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readHugoConfigurationOf } from "../src/import/hugo/config.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/hugo-import/", import.meta.url));

interface Expected {
  readonly configuration: unknown;
  readonly configDiagnostics: readonly { readonly id: string; readonly line: number }[];
}

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** One diagnostic as `[id, line, severity]`, so a test states the position it cares about. */
function positions(diagnostics: readonly { id: string; severity: string; pos?: { line: number } }[]): (readonly [string, number, string])[] {
  return diagnostics.map((finding) => [finding.id, finding.pos?.line ?? 0, finding.severity]);
}

test("the fixture parses to the pinned configuration and reports every unsupported setting at its line", () => {
  const expected = fixture<Expected>("expected.json");
  const parsed = readHugoConfigurationOf("hugo.toml", readFileSync(join(DIR, "source/hugo.toml"), "utf8"));
  assert.deepEqual(parsed.config, expected.configuration);
  assert.deepEqual(positions(parsed.diagnostics), expected.configDiagnostics.map((finding) => [finding.id, finding.line, "warning"]));
});

test("a YAML configuration carries the four settings, the base path, and the taxonomies", () => {
  const parsed = readHugoConfigurationOf(
    "hugo.yaml",
    ["baseURL: https://example.com/docs/", "title: Handbook", "contentDir: pages", "staticDir: public", "taxonomies:", "  tag: tags", "  category: categories"].join("\n"),
  );
  assert.deepEqual(parsed.config, {
    version: 1,
    format: "mizzen-hugo-config",
    file: "hugo.yaml",
    title: "Handbook",
    base: "/docs",
    contentDir: "pages",
    staticDir: "public",
    taxonomies: [{ name: "tags", line: 6 }, { name: "categories", line: 7 }],
    settings: [
      { key: "baseURL", line: 1, state: "supported" },
      { key: "title", line: 2, state: "supported" },
      { key: "contentDir", line: 3, state: "supported" },
      { key: "staticDir", line: 4, state: "supported" },
      { key: "taxonomies", line: 5, state: "unsupported", reason: "Mizzen has no taxonomy model; the terms are listed for a person" },
    ],
  });
  assert.deepEqual(
    parsed.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.line]),
    [["hugo.unsupported", "warning", 5]],
  );
});

test("JSON and a relative base URL are read, and a host-only URL has no base", () => {
  const json = readHugoConfigurationOf("config.json", '{"baseURL":"/guide/","contentDir":"content"}');
  assert.equal(json.config?.base, "/guide");
  const host = readHugoConfigurationOf("hugo.yaml", "baseURL: https://example.com\n");
  assert.equal(host.config?.base, "");
  const path = readHugoConfigurationOf("hugo.yaml", "baseURL: /\n");
  assert.equal(path.config?.base, "");
});

test("an empty configuration takes the Hugo defaults", () => {
  const parsed = readHugoConfigurationOf("hugo.yml", "");
  assert.equal(parsed.config?.title, "");
  assert.equal(parsed.config?.base, "");
  assert.equal(parsed.config?.contentDir, "content");
  assert.equal(parsed.config?.staticDir, "static");
  assert.deepEqual(parsed.config?.taxonomies, []);
  assert.deepEqual(parsed.config?.settings, []);
  assert.deepEqual(parsed.diagnostics, []);
});

test("a value of the wrong type is reported and not carried", () => {
  const parsed = readHugoConfigurationOf("hugo.yaml", "baseURL: 3\ntitle:\n  - a\n");
  assert.equal(parsed.config?.base, "");
  assert.equal(parsed.config?.title, "");
  assert.deepEqual(positions(parsed.diagnostics), [
    ["hugo.config", 1, "warning"],
    ["hugo.config", 2, "warning"],
  ]);
  assert.deepEqual(parsed.config?.settings.map((setting) => [setting.key, setting.state]), [
    ["baseURL", "unsupported"],
    ["title", "unsupported"],
  ]);
});

test("a folder outside the source refuses the configuration with its line", () => {
  for (const text of ["contentDir: /abs\n", "contentDir: ../pages\n", "contentDir: ''\n"]) {
    const parsed = readHugoConfigurationOf("hugo.yaml", text);
    assert.equal(parsed.config, undefined, text);
    assert.deepEqual(positions(parsed.diagnostics), [["hugo.directory", 1, "error"]], text);
  }
  const parsed = readHugoConfigurationOf("hugo.toml", 'staticDir = "../public"\n');
  assert.equal(parsed.config, undefined);
  assert.deepEqual(positions(parsed.diagnostics), [["hugo.directory", 1, "error"]]);
});

test("invalid YAML, an invalid TOML value, and a list root are refused at their position", () => {
  const yaml = readHugoConfigurationOf("hugo.yaml", "title: [\n");
  assert.equal(yaml.config, undefined);
  assert.deepEqual(yaml.diagnostics.map((finding) => [finding.id, finding.severity]), [["hugo.config", "error"]]);
  assert.equal(yaml.diagnostics[0]?.pos?.file, "hugo.yaml");

  const toml = readHugoConfigurationOf("hugo.toml", "title = \n");
  assert.equal(toml.config, undefined);
  assert.deepEqual(toml.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.line]), [["hugo.config", "error", 1]]);

  const list = readHugoConfigurationOf("hugo.yaml", "- a\n- b\n");
  assert.equal(list.config, undefined);
  assert.deepEqual(list.diagnostics.map((finding) => finding.id), ["hugo.config"]);
});

test("a malformed taxonomy is a warning and the rest of the configuration still reads", () => {
  const notMap = readHugoConfigurationOf("hugo.yaml", "taxonomies: [tags]\n");
  assert.deepEqual(notMap.config?.taxonomies, []);
  assert.deepEqual(notMap.diagnostics.filter((finding) => finding.id === "hugo.config").map((finding) => [finding.id, finding.pos?.line]), [["hugo.config", 1]]);

  const empty = readHugoConfigurationOf("hugo.yaml", "taxonomies:\n  tag: ''\n");
  assert.deepEqual(empty.config?.taxonomies, []);
  assert.deepEqual(empty.diagnostics.filter((finding) => finding.id === "hugo.config").map((finding) => [finding.id, finding.pos?.line]), [["hugo.config", 2]]);

  const number = readHugoConfigurationOf("hugo.toml", "[taxonomies]\ntag = 3\n");
  assert.deepEqual(number.config?.taxonomies, []);
  assert.deepEqual(number.diagnostics.filter((finding) => finding.id === "hugo.config").map((finding) => [finding.id, finding.pos?.line]), [["hugo.config", 2]]);

  const list = readHugoConfigurationOf("hugo.yaml", "taxonomies:\n  tag:\n    - tags\n");
  assert.deepEqual(list.config?.taxonomies, []);
  assert.deepEqual(list.diagnostics.filter((finding) => finding.id === "hugo.config").map((finding) => finding.id), ["hugo.config"]);
});

test("a nested YAML table is one top-level setting, and an unknown setting gets the generic reason", () => {
  const parsed = readHugoConfigurationOf("hugo.yaml", "markup:\n  goldmark:\n    renderer:\n      unsafe: true\nanalytics: true\n");
  assert.deepEqual(parsed.config?.settings, [
    { key: "markup", line: 1, state: "unsupported", reason: "Mizzen owns Markdown rendering" },
    { key: "analytics", line: 5, state: "unsupported", reason: "no Mizzen equivalent; review it by hand" },
  ]);
});

test("a duplicated TOML setting keeps the first value", () => {
  const parsed = readHugoConfigurationOf("hugo.toml", 'title = "first"\ntitle = "second"\n');
  assert.equal(parsed.config?.title, "first");
  assert.equal(parsed.config?.settings.length, 1);
});
