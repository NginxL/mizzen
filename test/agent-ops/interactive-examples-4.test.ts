/**
 * #1884: the local runner uses the declaration's approved sandbox profile and exposes the execution receipt, so a
 * reader can verify what ran without running it again.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFrontMatter } from "../../src/content/frontmatter.ts";
import { parseExampleDeclaration } from "../../src/examples/interactive.ts";
import { runInteractiveExample } from "../../src/examples/interactive-run.ts";
import { sandboxAvailable } from "../../src/pipeline/examples/run-shell.ts";
import { sandboxProfileDigest } from "../../src/runtime/sandbox-profile.ts";
import { exampleSite, TRIANGLE_YAML } from "../interactive-examples-fixture.ts";

async function declarationOf(root: string) {
  const text = `---\n${TRIANGLE_YAML}\n---\n`;
  const frontMatter = parseFrontMatter(text, "index.md");
  const parsed = await parseExampleDeclaration({
    raw: frontMatter.data.example,
    file: "index.md",
    text,
    sourceDir: root,
    pos: { file: "index.md", line: 2, column: 1, endLine: 2, endColumn: 9 },
  });
  assert.deepEqual(parsed.diagnostics, []);
  assert.ok(parsed.declaration);
  return parsed.declaration;
}

test("#1884 the runner honors the profile and records a verifiable receipt with the pinned inputs", async (t) => {
  const site = await exampleSite(t);
  const declaration = await declarationOf(site.root);
  const result = await runInteractiveExample({ sourceDir: site.root, declaration });
  if (!sandboxAvailable()) {
    t.skip("the host has no OS sandbox");
    return;
  }
  assert.deepEqual(result.problems, []);
  assert.equal(result.status, "ok");
  assert.equal(result.stdout, "triangle\n");
  assert.ok(result.receipt);
  assert.equal(result.receipt.profile, sandboxProfileDigest(declaration.runner.profile));
  assert.equal(result.receipt.version, 1);
  assert.deepEqual(result.receipt.command, ["/bin/sh", "-c", "printf 'triangle\\n'"]);
  assert.match(result.receipt.snapshot, /^[0-9a-f]{64}$/);
  assert.equal(result.receipt.exitCode, 0);
  assert.deepEqual(result.runtime, { name: "node", version: "24.0.0" });
  assert.deepEqual(result.dependencies, { three: "0.170.0" });

  const again = await runInteractiveExample({ sourceDir: site.root, declaration });
  assert.equal(again.receipt?.profile, result.receipt.profile);
  assert.equal(again.receipt?.snapshot, result.receipt.snapshot);
  assert.deepEqual(again.receipt?.stdout, result.receipt.stdout);
});

test("#1884 an invalid runner profile is refused with a positioned diagnostic", async (t) => {
  const broken = TRIANGLE_YAML.replace("      network:\n        allow: []", "      network:\n        allow: [{ host: 3 }]");
  const site = await exampleSite(t, { declaration: broken });
  const text = `---\n${broken}\n---\n`;
  const frontMatter = parseFrontMatter(text, "index.md");
  const parsed = await parseExampleDeclaration({
    raw: frontMatter.data.example,
    file: "index.md",
    text,
    sourceDir: site.root,
    pos: { file: "index.md", line: 2, column: 1, endLine: 2, endColumn: 9 },
  });
  const error = parsed.diagnostics.find(({ id }) => id === "example.invalid");
  assert.ok(error);
  assert.match(error.message, /sandbox profile is invalid/);
  assert.equal(error.pos?.line, 2);
});
