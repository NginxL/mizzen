import assert from "node:assert/strict";
import { test } from "node:test";
import { parseToml } from "../src/import/hugo/toml.ts";

test("the TOML subset reads dotted keys, tables, scalars, and lists", () => {
  const parsed = parseToml(
    [
      "# a comment with a # inside it",
      'baseURL = "https://docs.example.com/handbook/#top"',
      "title = 'Hugo Handbook'",
      "draft = true",
      "weight = 2.5",
      "date = 2024-05-01",
      'aliases = ["/old/first/", "/old/second/"]',
      "empty = []",
      "quoted.\"dotted key\" = 3",
      "",
      "[taxonomies]",
      'tag = "tags"',
      "",
      "[markup.goldmark.renderer]",
      "unsafe = false",
    ].join("\n"),
  );
  assert.deepEqual(parsed.error, undefined);
  assert.deepEqual(parsed.document?.entries, [
    { key: ["baseURL"], line: 2, value: "https://docs.example.com/handbook/#top" },
    { key: ["title"], line: 3, value: "Hugo Handbook" },
    { key: ["draft"], line: 4, value: true },
    { key: ["weight"], line: 5, value: 2.5 },
    { key: ["date"], line: 6, value: "2024-05-01" },
    { key: ["aliases"], line: 7, value: ["/old/first/", "/old/second/"] },
    { key: ["empty"], line: 8, value: [] },
    { key: ["quoted", "dotted key"], line: 9, value: 3 },
    { key: ["taxonomies", "tag"], line: 12, value: "tags" },
    { key: ["markup", "goldmark", "renderer", "unsafe"], line: 15, value: false },
  ]);
  assert.deepEqual(parsed.document?.tables, [
    { key: ["taxonomies"], line: 11 },
    { key: ["markup", "goldmark", "renderer"], line: 14 },
  ]);
});

test("a TOML string may hold an escaped quote and a bare date keeps its text", () => {
  const parsed = parseToml('title = "a \\"b\\" c"\ndate = 2024-05-01T10:20:30Z\n');
  assert.deepEqual(parsed.document?.entries.map((entry) => entry.value), ['a "b" c', "2024-05-01T10:20:30Z"]);
});

test("a line outside the subset is refused at its own line", () => {
  for (const [text, line, message] of [
    ["a = 1\n[[table]]\n", 2, "array of tables"],
    ["a = 1\n[table\n", 2, "not closed"],
    ["a = 1\n[ ]\n", 2, "not a dotted key"],
    ["a = 1\nbare\n", 2, "not `key = value`"],
    ["a = 1\n\"unterminated = 2\n", 2, "not `key = value`"],
    ["a = 1\nb =\n", 2, "value is not"],
    ["a = 1\nb = [1, [2]]\n", 2, "value is not"],
    ["a = 1\nb = { c = 2 }\n", 2, "value is not"],
    ["a = 1\nb = \"unterminated\n", 2, "value is not"],
    ["a = 1\nb = 'unterminated\n", 2, "value is not"],
    ["a = 1\nb = \"\\uZZZZ\"\n", 2, "value is not"],
    ["a = 1\nb = bare word\n", 2, "value is not"],
  ] as const) {
    const parsed = parseToml(text);
    assert.equal(parsed.document, undefined);
    assert.equal(parsed.error?.line, line, text);
    assert.match(parsed.error?.message ?? "", new RegExp(message), text);
  }
});

test("an empty document is a document with no entries", () => {
  assert.deepEqual(parseToml("\n# only a comment\n"), { document: { entries: [], tables: [] } });
});
