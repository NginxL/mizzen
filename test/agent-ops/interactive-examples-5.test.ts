/**
 * #1877: runtime and dependency versions are pinned by an explicit lock step. A normal build reads the lock and
 * reports an unlocked or changed example instead of resolving or downloading anything.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.ts";
import { INTERACTIVE_LOCK_FILE } from "../../src/examples/interactive.ts";
import { exampleSite, TRIANGLE_YAML } from "../interactive-examples-fixture.ts";

const lock = (root: string) => main(["examples", "embeds", "lock", root], { log: () => {}, error: () => {} });

test("#1877 an unlocked example is refused and the explicit lock step fixes it", async (t) => {
  const site = await exampleSite(t, { lock: false });
  const locked = await site.run();
  const error = locked.diagnostics.find(({ id }) => id === "example.unlocked");
  assert.ok(error);
  assert.equal(error.severity, "error");
  assert.match(error.help ?? "", /mizzen examples embeds lock/);

  assert.equal(await lock(site.root), 0);
  const text = await readFile(join(site.root, INTERACTIVE_LOCK_FILE), "utf8");
  const value = JSON.parse(text) as {
    version: number;
    examples: Record<string, { declaration: string; runtime: { name: string; version: string }; dependencies: Record<string, string>; files: Record<string, string> }>;
  };
  assert.equal(value.version, 1);
  const entry = value.examples.triangle!;
  assert.equal(entry.runtime.version, "24.0.0");
  assert.equal(entry.runtime.name, "node");
  assert.deepEqual(entry.dependencies, { three: "0.170.0" });
  assert.deepEqual(Object.keys(entry.files), ["index.html", "src/main.ts"]);
  assert.match(entry.files["src/main.ts"]!, /^[0-9a-f]{64}$/);
  assert.match(entry.declaration, /^[0-9a-f]{64}$/);

  // A normal build reads the lock and writes nothing back.
  const before = await readFile(join(site.root, INTERACTIVE_LOCK_FILE), "utf8");
  const fresh = await site.run();
  assert.equal(fresh.diagnostics.filter(({ id }) => id === "example.unlocked").length, 0);
  assert.equal(await readFile(join(site.root, INTERACTIVE_LOCK_FILE), "utf8"), before);
  assert.equal((await site.example())?.state, "unsupported");
});

test("#1877 a changed declaration needs a new lock", async (t) => {
  const site = await exampleSite(t);
  assert.equal((await site.run()).diagnostics.filter(({ id }) => id === "example.unlocked").length, 0);
  const source = await readFile(site.source, "utf8");
  await site.run();
  await import("node:fs/promises").then(({ writeFile }) =>
    writeFile(site.source, source.replace("A triangle drawn on a canvas.", "A changed explanation.")),
  );
  const changed = await site.run();
  const error = changed.diagnostics.find(({ id }) => id === "example.unlocked");
  assert.ok(error);
  assert.match(error.message, /declaration changed/);
});

test("#1877 the lock file is not created or changed by a build", async (t) => {
  const site = await exampleSite(t, { lock: false });
  await site.run();
  await assert.rejects(readFile(join(site.root, INTERACTIVE_LOCK_FILE), "utf8"), /ENOENT/);
});
