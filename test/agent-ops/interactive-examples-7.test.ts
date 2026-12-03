/**
 * #1887: manifests and embeds are generated from the lock in a stable file order, so two offline builds write
 * byte-identical payloads, and the declaration's file order never changes them.
 */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { build } from "../../src/pipeline/build.ts";
import { exampleSite } from "../interactive-examples-fixture.ts";

async function published(out: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const walk = async (folder: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(join(out, folder), { withFileTypes: true })) {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await walk(join(folder, entry.name), path);
      else if (entry.isFile()) files.set(path, await readFile(join(out, path), "utf8"));
    }
  };
  await walk("examples", "examples");
  files.set("interactive-examples.json", await readFile(join(out, "interactive-examples.json"), "utf8"));
  return files;
}

test("#1887 two offline builds produce byte-identical assets and manifests", async (t) => {
  const site = await exampleSite(t, {
    declaration: (await import("../interactive-examples-fixture.ts")).TRIANGLE_YAML.replace(
      "  fallback: A triangle drawn on a canvas.",
      "  fallback: A triangle drawn on a canvas.\n  embeds: [stackblitz, codesandbox]",
    ),
  });
  await site.run();
  const second = join(site.parent, "out-2");
  await build({ ...site.settings, out: second });
  const first = await published(site.out);
  assert.deepEqual(await published(second), first);
  assert.ok(first.size >= 5);

  const stackblitz = JSON.parse(await readFile(join(site.out, "examples/triangle/stackblitz.json"), "utf8")) as { files: Record<string, string> };
  assert.deepEqual(Object.keys(stackblitz.files), ["index.html", "src/main.ts"], "files are written in path order");
});

test("#1887 the declaration's file order does not change the payload", async (t) => {
  const ordered = await exampleSite(t, {
    declaration: (await import("../interactive-examples-fixture.ts")).TRIANGLE_YAML,
  });
  await ordered.run();
  const reversed = await exampleSite(t, {
    declaration: (await import("../interactive-examples-fixture.ts")).TRIANGLE_YAML.replace(
      "  files:\n    - src/main.ts\n    - index.html",
      "  files:\n    - index.html\n    - src/main.ts",
    ),
  });
  await reversed.run();
  assert.equal(
    await readFile(join(ordered.out, "examples/triangle/stackblitz.json"), "utf8"),
    await readFile(join(reversed.out, "examples/triangle/stackblitz.json"), "utf8"),
  );
});
