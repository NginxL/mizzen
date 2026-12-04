import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/hugo-import/", import.meta.url));

test("the Hugo import fixture holds its documented inventory", () => {
  const files = (readdirSync(join(DIR, "source"), { recursive: true }) as string[])
    .filter((path) => statSync(join(DIR, "source", path)).isFile())
    .map((path) => path.replace(/\\/g, "/"))
    .sort();
  assert.deepEqual(files, [
    "README.md",
    "assets/css/custom.css",
    "content/_index.md",
    "content/guide/cover.png",
    "content/guide/index.md",
    "content/guide/setup.md",
    "content/posts/first.md",
    "hugo.toml",
    "layouts/single.html",
    "static/images/logo.svg",
    "static/robots.txt",
    "themes/docs/theme.toml",
  ]);

  const readme = readFileSync(join(DIR, "README.md"), "utf8");
  for (const path of files) assert.ok(readme.includes(`\`source/${path}\``), `the README names ${path}`);
});
