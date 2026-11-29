import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { buildModel } from "../src/model/build.ts";

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "data-table-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const ITEMS = "- id: a\n  name: Alpha\n  status: stable\n- id: b\n  name: Beta\n  status: beta\n- id: c\n  name: Gamma\n  status: stable\n";

test("a data table renders Markdown-table markup in the page and a pipe table in the twin", async () => {
  const root = tree({
    "mizzen.yml": "collections:\n  items:\n    source: _data/items.yml\n",
    "_data/items.yml": ITEMS,
    "page.md": '::data-table{from=items columns=name,status sort=name where="status=stable"}\n',
  });
  try {
    const { site, diagnostics } = await buildModel(root);
    assert.deepEqual(diagnostics, []);
    const page = site.pages[0]!;
    assert.match(page.html, /<table[^>]*>/);
    const names = [...page.html.matchAll(/<td>(Alpha|Beta|Gamma)<\/td>/g)].map((match) => match[1]);
    assert.deepEqual(names, ["Alpha", "Gamma"]);
    assert.equal(
      page.markdown,
      "| name | status |\n| --- | --- |\n| Alpha | stable |\n| Gamma | stable |\n",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("empty fills only missing and null cells in HTML and the Markdown twin", async () => {
  const root = tree({
    "_data/items.json": JSON.stringify([
      { id: "missing" },
      { id: "null", value: null },
      { id: "blank", value: "" },
      { id: "zero", value: 0 },
      { id: "false", value: false },
    ]),
    "page.md": [
      '::data-table{from=items columns=id,value sort=value empty="n/a | not measured"}',
      "::data-table{from=items columns=id,value sort=value}",
      "",
    ].join("\n\n"),
  });
  try {
    const { site, diagnostics } = await buildModel(root);
    assert.deepEqual(diagnostics, []);
    const page = site.pages[0]!;
    const cells = [...page.html.matchAll(/<td>(.*?)<\/td>/g)].map((match) => match[1]);
    assert.deepEqual(cells, [
      "blank", "", "missing", "n/a | not measured", "null", "n/a | not measured", "zero", "0", "false", "false",
      "blank", "", "missing", "", "null", "", "zero", "0", "false", "false",
    ]);
    assert.equal(page.markdown, [
      "| id | value |",
      "| --- | --- |",
      "| blank |  |",
      "| missing | n/a \\| not measured |",
      "| null | n/a \\| not measured |",
      "| zero | 0 |",
      "| false | false |",
      "",
      "| id | value |",
      "| --- | --- |",
      "| blank |  |",
      "| missing |  |",
      "| null |  |",
      "| zero | 0 |",
      "| false | false |",
      "",
      "",
    ].join("\n"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the table twin preserves a literal backslash next to a pipe", async () => {
  const value = String.raw`part\|label`;
  const root = tree({
    "_data/items.yml": `- name: '${value}'\n  status: ready\n`,
    "page.md": "::data-table{from=items columns=name,status}\n",
  });
  try {
    const { site, diagnostics } = await buildModel(root);
    assert.deepEqual(diagnostics, []);
    const page = site.pages[0]!;
    assert.ok(page.html.includes(`<td>${value}</td>\n<td>ready</td>`));
    writeFileSync(join(root, "twin.md"), page.markdown);
    const rebuilt = await buildModel(root);
    const twin = rebuilt.site.pages.find((candidate) => candidate.source.file === "twin.md");
    assert.ok(twin?.html.includes(`<td>${value}</td>\n<td>ready</td>`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a table can read a list in _data, and an unknown column is one error with the row still rendered", async () => {
  const root = tree({
    "_data/regions.yml": "- id: north\n  name: North\n- id: south\n  name: South\n",
    "page.md": "::data-table{from=regions columns=name,missing}\n",
  });
  try {
    const { site, diagnostics } = await buildModel(root);
    assert.deepEqual(diagnostics.map((diagnostic) => diagnostic.id), ["data.table-unknown-column"]);
    assert.match(site.pages[0]!.html, /North/);
    assert.match(site.pages[0]!.html, /South/);
    assert.match(site.pages[0]!.markdown, /\| name \| missing \|/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing source or missing attributes is one error and leaves the page renderable", async () => {
  const root = tree({
    "page.md": "::data-table{from=nope columns=name}\n\n::data-table{from=items}\n",
  });
  try {
    const { site, diagnostics } = await buildModel(root);
    assert.deepEqual(
      diagnostics.map((diagnostic) => diagnostic.id),
      ["data.table-unknown-source", "data.table-attributes"],
    );
    assert.match(site.pages[0]!.html, /<p/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a mapping collection's real id is a column and equal sort values fall back to the id", async () => {
  const root = tree({
    "mizzen.yml": "collections:\n  releases:\n    source: _data/releases.yml\n",
    "_data/releases.yml": "z:\n  name: Zulu\n  rank: 1\na:\n  name: Alpha\n  rank: 1\n",
    "page.md": "::data-table{from=releases columns=id,name sort=rank}\n",
  });
  try {
    const { site, diagnostics } = await buildModel(root);
    assert.deepEqual(diagnostics, []);
    const page = site.pages[0]!;
    assert.deepEqual([...page.html.matchAll(/<td>([az])<\/td>/g)].map((match) => match[1]), ["a", "z"]);
    assert.equal(
      page.markdown,
      "| id | name |\n| --- | --- |\n| a | Alpha |\n| z | Zulu |\n",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a list collection uses its configured id field for columns=id", async () => {
  const root = tree({
    "mizzen.yml": "collections:\n  items:\n    source: _data/items.yml\n    id: slug\n",
    "_data/items.yml": "- slug: second\n  name: Second\n- slug: first\n  name: First\n",
    "page.md": "::data-table{from=items columns=id,name}\n",
  });
  try {
    const { site, diagnostics } = await buildModel(root);
    assert.deepEqual(diagnostics, []);
    assert.match(site.pages[0]!.html, /<td>second<\/td>/);
    assert.match(site.pages[0]!.html, /<td>first<\/td>/);
    assert.doesNotMatch(site.pages[0]!.html, /data\.table-unknown-column/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
