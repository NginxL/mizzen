import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readTheDocsConfigurationOf } from "../src/import/readthedocs/config.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/readthedocs-import/", import.meta.url));

interface Expected {
  readonly file: string;
  readonly docsRoot: string;
  readonly builder: string;
  readonly tools: readonly unknown[];
  readonly settings: readonly unknown[];
  readonly diagnostics: readonly { readonly id: string; readonly line: number }[];
}

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** One diagnostic as `[id, line]`, so a test states the position it cares about. */
function positions(diagnostics: readonly { id: string; pos?: { line: number } }[]): (readonly [string, number])[] {
  return diagnostics.map((finding) => [finding.id, finding.pos?.line ?? 0]);
}

test("the fixture parses to the pinned configuration and reports every unsupported setting at its line", () => {
  const expected = fixture<Expected>("expected.json");
  const parsed = readTheDocsConfigurationOf(expected.file, readFileSync(join(DIR, "source", expected.file), "utf8"));
  assert.ok(parsed.config !== undefined);
  assert.deepEqual(
    { docsRoot: parsed.config.docsRoot, builder: parsed.config.builder, tools: parsed.config.tools, settings: parsed.config.settings },
    { docsRoot: expected.docsRoot, builder: expected.builder, tools: expected.tools, settings: expected.settings },
  );
  assert.deepEqual(positions(parsed.diagnostics), expected.diagnostics.map((finding) => [finding.id, finding.line]));
  assert.deepEqual(
    parsed.config.settings.filter((setting) => setting.state === "unsupported").map((setting) => setting.key),
    ["build", "formats", "submodules"],
  );
});

test("a file without version 2 is refused, so no key is guessed", () => {
  for (const text of ["sphinx:\n  configuration: docs/conf.py\n", "version: 1\nsphinx:\n  configuration: docs/conf.py\n"]) {
    const parsed = readTheDocsConfigurationOf(".readthedocs.yaml", text);
    assert.equal(parsed.config, undefined);
    assert.deepEqual(positions(parsed.diagnostics), [["readthedocs.version", 1]]);
  }
  const quoted = readTheDocsConfigurationOf(".readthedocs.yaml", 'version: "2"\n');
  assert.equal(quoted.config?.builder, "html");
  assert.equal(quoted.config?.docsRoot, "");
  assert.deepEqual(quoted.diagnostics, []);
});

test("invalid YAML is refused at the parser's position", () => {
  const parsed = readTheDocsConfigurationOf(".readthedocs.yaml", "version: 2\nsphinx: [\n");
  assert.equal(parsed.config, undefined);
  assert.deepEqual(parsed.diagnostics.map((finding) => [finding.id, finding.severity]), [["readthedocs.yaml", "error"]]);
  assert.equal(parsed.diagnostics[0]?.pos?.file, ".readthedocs.yaml");
});

test("a docs path outside the source is reported and the docs root stays empty", () => {
  for (const configuration of ["/abs/conf.py", "../conf.py", "[a]"]) {
    const parsed = readTheDocsConfigurationOf(".readthedocs.yaml", `version: 2\nsphinx:\n  configuration: ${configuration}\n`);
    assert.equal(parsed.config?.docsRoot, "");
    assert.deepEqual(positions(parsed.diagnostics), [["readthedocs.docs-root", 3]]);
  }
});

test("an unknown key is an error, not a silent mapping", () => {
  const parsed = readTheDocsConfigurationOf(
    ".readthedocs.yaml",
    "version: 2\nsphinx:\n  configuration: conf.py\n  theme: furo\nbuild:\n  tools:\n    deno: \"2\"\n",
  );
  assert.equal(parsed.config?.docsRoot, "");
  assert.deepEqual(positions(parsed.diagnostics), [
    ["readthedocs.unknown", 4],
    ["readthedocs.unsupported", 5],
    ["readthedocs.unknown", 7],
  ]);
  assert.ok(parsed.config?.settings.some((setting) => setting.key === "sphinx.theme" && setting.state === "unsupported"));
});

test("an unknown top-level key and a sphinx value that is not a mapping are errors", () => {
  const parsed = readTheDocsConfigurationOf(".readthedocs.yaml", "version: 2\nanalytics: true\nsphinx: docs/conf.py\n");
  assert.deepEqual(positions(parsed.diagnostics), [
    ["readthedocs.unknown", 2],
    ["readthedocs.unknown", 3],
  ]);
  assert.ok(parsed.config?.settings.some((setting) => setting.key === "analytics" && setting.state === "unsupported"));
});

test("an unmapped builder and fail_on_warning are warnings, and the html builder stays the default", () => {
  const parsed = readTheDocsConfigurationOf(
    ".readthedocs.yaml",
    "version: 2\nsphinx:\n  configuration: docs/conf.py\n  builder: [singlehtml]\n  fail_on_warning: true\n",
  );
  assert.equal(parsed.config?.builder, "html");
  assert.deepEqual(positions(parsed.diagnostics), [
    ["readthedocs.unsupported", 4],
    ["readthedocs.unsupported", 5],
  ]);
  assert.deepEqual(
    parsed.config?.settings.map((setting) => [setting.key, setting.state]),
    [
      ["version", "supported"],
      ["sphinx.configuration", "supported"],
      ["sphinx.builder", "unsupported"],
      ["sphinx.fail_on_warning", "unsupported"],
    ],
  );
});
