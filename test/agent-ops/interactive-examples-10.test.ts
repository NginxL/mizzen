/**
 * #1896: one pinned example becomes both embed formats and runs in the local sandbox. The end-to-end check proves the
 * digests are stable, a private/unlisted file never reaches the output, and the build makes no network request.
 */
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.ts";
import { sandboxAvailable } from "../../src/pipeline/examples/run-shell.ts";
import { EXAMPLE_PROVIDERS, INTERACTIVE_LOCK_FILE } from "../../src/examples/interactive.ts";
import { exampleSite, TRIANGLE_YAML } from "../interactive-examples-fixture.ts";

const both = TRIANGLE_YAML.replace(
  "  fallback: A triangle drawn on a canvas.",
  "  fallback: A triangle drawn on a canvas.\n  embeds: [stackblitz, codesandbox]",
);

async function allFiles(folder: string, prefix = ""): Promise<Array<{ path: string; text: string }>> {
  const files: Array<{ path: string; text: string }> = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...(await allFiles(join(folder, entry.name), path)));
    else if (entry.isFile()) files.push({ path, text: await readFile(join(folder, entry.name), "utf8") });
  }
  return files;
}

test("#1896 one example becomes two manifests and a verified local run, with no leak and no network", async (t) => {
  const site = await exampleSite(t, { declaration: both });
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls.push(String(input));
    throw new Error("the build must stay offline");
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  const io = { log: () => {}, error: () => {} };
  assert.equal(await main(["examples", "embeds", "lock", site.root], io), 0);
  if (!sandboxAvailable()) {
    t.skip("the host has no OS sandbox");
    return;
  }
  let printed = "";
  assert.equal(
    await main(["examples", "embeds", "run", site.root, "--name", "triangle"], { log: (text) => { printed += text; }, error: () => {} }),
    0,
  );
  const run = JSON.parse(printed) as { status: string; runtime: { name: string; version: string }; receipt: { version: number; status: string; exitCode: number } };
  assert.equal(run.status, "ok");
  assert.equal(run.runtime.name, "node");
  assert.equal(run.runtime.version, "24.0.0");
  assert.equal(run.receipt.status, "ok");
  assert.equal(run.receipt.exitCode, 0);

  const lockFile = JSON.parse(await readFile(join(site.root, INTERACTIVE_LOCK_FILE), "utf8")) as {
    examples: Record<string, { declaration: string; receipt?: { status: string }; error?: unknown }>;
  };
  assert.equal(lockFile.examples.triangle?.receipt?.status, "ok");
  assert.equal(lockFile.examples.triangle?.error, undefined);

  const result = await site.run();
  assert.equal(result.diagnostics.filter(({ id }) => id === "example.unlocked" || id === "example.run-failed").length, 0);
  const example = await site.example();
  assert.ok(example);
  assert.equal(example.state, "ready");
  assert.deepEqual(example.embeds.map(({ provider }) => provider), [...EXAMPLE_PROVIDERS]);
  assert.ok(example.embeds.every(({ active }) => active));

  const published = await allFiles(join(site.out, "examples"));
  const paths = published.map(({ path }) => path).sort();
  assert.ok(paths.includes("triangle/stackblitz.json"));
  assert.ok(paths.includes("triangle/codesandbox.json"));
  assert.ok(paths.includes("triangle/fallback.html"));
  assert.ok(paths.some((path) => /^triangle\/[0-9a-f]{64}\/src\/main\.ts$/.test(path)));
  assert.ok(!paths.some((path) => /notes\.md|private\.txt/.test(path)), "an unlisted file never reaches the output");
  for (const file of published) assert.doesNotMatch(file.text, /PRIVATE_TOKEN|not-for-publication/);
  assert.deepEqual(calls, [], "the build made no network request");

  const report = JSON.parse(await readFile(join(site.out, "interactive-examples.json"), "utf8")) as {
    examples: Array<{ name: string; state: string; files: Array<{ path: string; sha256: string }> }>;
  };
  assert.equal(report.examples[0]?.state, "ready");
  assert.deepEqual(report.examples[0]?.files.map(({ path }) => path), ["index.html", "src/main.ts"]);
});

test("#1896 a hidden or credential file is refused before it can leak", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("    - index.html", "    - index.html\n    - .env"),
    files: { "_examples/triangle/.env": "TOKEN=hidden\n" },
  });
  const result = await site.run();
  const error = result.diagnostics.find(({ id }) => id === "example.invalid");
  assert.ok(error);
  assert.match(error.message, /hidden or names a credential/);
  assert.equal(await site.example(), null);
});
