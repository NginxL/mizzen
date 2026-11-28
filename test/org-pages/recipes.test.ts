/** Every snippet in the three org-pages recipes is copied from the fixture site, line for line. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { generate } from "../../fixtures/org-pages/generate.ts";

const RECIPES = ["dashboard-from-data.md", "lookup-collection.md", "progress-board.md"];
const FENCE = /^```\w+ file=(\S+)\n([\s\S]*?)\n```$/gm;

const files = new Map(generate());

/** True when `snippet` is a run of whole lines of `text`, ignoring the indent the snippet was cut at. */
function contains(text: string, snippet: string): boolean {
  const lines = text.split("\n");
  const wanted = snippet.split("\n");
  const common = Math.min(...wanted.filter((line) => line.trim() !== "").map((line) => line.length - line.trimStart().length));
  const bare = wanted.map((line) => line.slice(common));
  for (let start = 0; start + bare.length <= lines.length; start++) {
    for (let indent = 0; indent <= 8; indent++) {
      if (bare.every((line, i) => lines[start + i]!.slice(indent) === line && lines[start + i]!.slice(0, indent).trim() === "")) return true;
    }
  }
  return false;
}

for (const name of RECIPES) {
  const text = readFileSync(new URL(`../../recipes/${name}`, import.meta.url), "utf8");

  test(`${name}: each snippet is in the fixture`, () => {
    const snippets = [...text.matchAll(FENCE)];
    assert.ok(snippets.length >= 3, "the recipe shows its snippets");
    for (const [, path, body] of snippets) {
      const source = files.get(path!);
      assert.ok(source !== undefined, `${name}: the fixture has no ${path}`);
      assert.ok(contains(source, body!), `${name}: a snippet of ${path} is not in the fixture:\n${body}`);
    }
  });
}
