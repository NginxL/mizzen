/**
 * #1888: the renderer payload names all four states, and a failed locked run keeps its own source position in the
 * payload, page JSON, and a diagnostic.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { SandboxReceipt } from "../../src/contracts/permissions.ts";
import {
  collectExamples,
  exampleErrorOf,
  interactiveLockEntry,
  readInteractiveLock,
  writeInteractiveLock,
} from "../../src/examples/interactive.ts";
import { exampleSite, TRIANGLE_YAML } from "../interactive-examples-fixture.ts";

const digest = (letter: string) => letter.repeat(64);

function failedReceipt(): SandboxReceipt {
  return {
    version: 1,
    profile: digest("a"),
    snapshot: digest("b"),
    command: ["/bin/sh", "-c", "exit 1"],
    env: [],
    status: "failed",
    exitCode: 1,
    stdout: { sha256: digest("c"), bytes: 0 },
    stderr: { sha256: digest("d"), bytes: 24 },
    artifacts: [],
    resources: { durationMs: 1, diskBytes: 0, outputBytes: 0 },
  };
}

test("#1888 a failed run is `failed` with its own source position in the payload and a diagnostic", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("  fallback: A triangle drawn on a canvas.", "  fallback: A triangle drawn on a canvas.\n  embeds: [stackblitz]"),
  });
  const collected = await collectExamples(site.root);
  const found = collected.examples[0]!;
  const { lock } = await readInteractiveLock(site.root);
  const entry = interactiveLockEntry(found.declaration, found.files);
  const error = exampleErrorOf(found.declaration, { status: "failed", stderr: "src/main.ts:2:1: expected a canvas\n" });
  assert.ok(error);
  assert.equal(error.pos.line, 2);
  assert.equal(error.pos.column, 1);
  await writeInteractiveLock(site.root, {
    version: 1,
    examples: { [found.declaration.name]: { ...entry, receipt: failedReceipt(), error } },
  });

  const result = await site.run();
  const diagnostic = result.diagnostics.find(({ id }) => id === "example.run-failed");
  assert.ok(diagnostic);
  assert.equal(diagnostic.severity, "warning");
  assert.equal(diagnostic.pos?.line, 2);
  assert.match(diagnostic.message, /triangle/);

  const example = await site.example();
  assert.ok(example);
  assert.equal(example.state, "failed");
  assert.deepEqual(example.states, ["loading", "ready", "failed", "unsupported"]);
  assert.equal(example.error?.pos.file, "_examples/triangle/src/main.ts");
  assert.equal(example.error?.pos.line, 2);
  assert.equal(example.receipt?.status, "failed");

  const pageJson = JSON.parse(await readFile(join(site.out, "index.json"), "utf8")) as {
    example: { state: string; error: { file: string; line: number; column: number } };
  };
  assert.equal(pageJson.example.state, "failed");
  assert.deepEqual(pageJson.example.error, { code: "example.run-failed", message: error.message, file: "_examples/triangle/src/main.ts", line: 2, column: 1 });
});

test("#1888 every state is distinguishable, and a clean run is ready", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("  fallback: A triangle drawn on a canvas.", "  fallback: A triangle drawn on a canvas.\n  embeds: [codesandbox]"),
  });
  const collected = await collectExamples(site.root);
  const found = collected.examples[0]!;
  const entry = interactiveLockEntry(found.declaration, found.files);
  const receipt: SandboxReceipt = { ...failedReceipt(), status: "ok", exitCode: 0 };
  await writeInteractiveLock(site.root, { version: 1, examples: { [found.declaration.name]: { ...entry, receipt } } });
  await site.run();
  const example = await site.example();
  assert.ok(example);
  assert.equal(example.state, "ready");
  assert.equal(example.error, undefined);

  const idle = await exampleSite(t);
  await idle.run();
  assert.equal((await idle.example())?.state, "unsupported");
});
