// acc-029-scale-reliability-5: cache identity covers content, snapshot, capabilities, and policy, so a differently authorized session cannot reuse a restricted answer.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../../src/config/load.ts";
import { cacheKey, type CacheKeyOptions } from "../../src/pipeline/cache.ts";

function tree(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "mizzen-scale-5-"));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), contents, "utf8");
  }
  return root;
}

function fixture(): { root: string; theme: string; outputs: string; options: CacheKeyOptions } {
  const root = tree({ "mizzen.yml": "title: Scale\n", "index.md": "# Home\n" });
  const theme = tree({ "src/index.ts": 'export const theme = { name: "scale" };\n' });
  const outputs = tree({ "html.ts": 'export const html = { name: "html", run: () => [] };\n' });
  return {
    root,
    theme,
    outputs,
    options: {
      root,
      sourceDir: root,
      config: loadConfig(root).config,
      themeRoot: theme,
      outputsDir: outputs,
      defaultLayout: "doc",
      themeFiles: ["styles.css"],
    },
  };
}

test("content, snapshot, capabilities, and policy each change the key", async () => {
  const { root, theme, outputs, options } = fixture();
  try {
    const base = await cacheKey(options);
    const restricted = await cacheKey({ ...options, snapshot: "snap-a", capabilities: ["read"], policy: "policy-a" });
    assert.notEqual(restricted, base, "a restricted answer has its own entry");
    assert.equal(await cacheKey({ ...options, snapshot: "snap-a", capabilities: ["read"], policy: "policy-a" }), restricted);

    assert.notEqual(await cacheKey({ ...options, snapshot: "snap-b", capabilities: ["read"], policy: "policy-a" }), restricted);
    assert.notEqual(await cacheKey({ ...options, snapshot: "snap-a", capabilities: ["read", "search"], policy: "policy-a" }), restricted);
    assert.notEqual(await cacheKey({ ...options, snapshot: "snap-a", capabilities: ["read"], policy: "policy-b" }), restricted);

    writeFileSync(join(root, "index.md"), "# Changed\n");
    assert.notEqual(await cacheKey({ ...options, snapshot: "snap-a", capabilities: ["read"], policy: "policy-a" }), restricted);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(theme, { recursive: true, force: true });
    rmSync(outputs, { recursive: true, force: true });
  }
});

test("a capability set is a set, and an absent one is not a grant", async () => {
  const { root, theme, outputs, options } = fixture();
  try {
    const one = await cacheKey({ ...options, capabilities: ["read", "search"] });
    assert.equal(await cacheKey({ ...options, capabilities: ["search", "read", "read"] }), one);
    assert.notEqual(await cacheKey({ ...options, capabilities: ["read"] }), one);
    assert.notEqual(await cacheKey({ ...options, capabilities: ["read", "search", "write"] }), one);
    assert.notEqual(await cacheKey(options), one, "no session identity is not the same as a read-and-search grant");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(theme, { recursive: true, force: true });
    rmSync(outputs, { recursive: true, force: true });
  }
});
