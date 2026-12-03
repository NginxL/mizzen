// acc-029-client-compatibility-8: a fixed result with one pass, one failure, and one unexecuted harness renders as agreeing JSON and Markdown; acc-029-client-compatibility is the end-to-end evidence in the harness run below.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compatibilityMatrix, type CompatibilityReport } from "../../src/clients/matrix.ts";
import { runHarnesses } from "../../src/clients/harness.ts";
import { version } from "../../src/index.ts";
import { SUPPORTED_VERSIONS } from "../../src/mcp/server.ts";

function fixture(): CompatibilityReport {
  return JSON.parse(readFileSync(new URL("../fixtures/client-compatibility/matrix.json", import.meta.url), "utf8")) as CompatibilityReport;
}

test("the fixed matrix renders pass, failure, and unexecuted in agreeing JSON and Markdown", { timeout: 60_000 }, () => {
  const report = fixture();
  const matrix = compatibilityMatrix(report);
  assert.deepEqual(compatibilityMatrix(report), matrix, "the same input gives the same bytes");

  const document = JSON.parse(matrix.json);
  assert.equal(document.version, 1);
  assert.equal(document.mizzen, report.mizzen);
  assert.deepEqual(document.protocolVersions, report.protocolVersions);
  assert.deepEqual(document.capabilities, report.capabilities);
  assert.deepEqual(document.summary, { pass: 1, fail: 1, skipped: 1 });
  assert.deepEqual(document.harnesses.map((harness: { id: string }) => harness.id), ["cli", "gateway", "mcp"]);

  for (const harness of document.harnesses) {
    const row = matrix.markdown.split("\n").find((line) => line.startsWith(`| ${harness.id} |`));
    assert.ok(row, `no Markdown row for ${harness.id}`);
    assert.ok(row.includes(`| ${harness.outcome} |`), `${harness.id} disagrees on ${harness.outcome}: ${row}`);
  }
  assert.match(matrix.markdown, /1 pass, 1 fail, 1 skipped\./);
  assert.match(matrix.markdown, /\| gateway \|[^\n]*\| skipped \| waits on the gateway session \|/);
});

test("harnesses run through the boundary produce a matrix that keeps the skipped harness visible", { timeout: 60_000 }, async () => {
  const harnesses = await runHarnesses([
    { id: "pass", capabilities: ["tools"], run: async () => ({ detail: "ok" }) },
    { id: "fail", capabilities: ["tools"], run: async () => { throw new Error("boom"); } },
    { id: "skipped", capabilities: ["tools"], run: async () => ({ skipped: true }) },
  ]);
  const matrix = compatibilityMatrix({
    mizzen: version,
    protocolVersions: SUPPORTED_VERSIONS,
    capabilities: ["tools"],
    harnesses,
  });
  const document = JSON.parse(matrix.json);
  assert.equal(document.mizzen, version);
  assert.deepEqual(document.protocolVersions, [...SUPPORTED_VERSIONS]);
  assert.deepEqual(document.summary, { pass: 1, fail: 1, skipped: 1 });
  assert.match(matrix.markdown, /\| skipped \| tools \| skipped \| — \|/);
});
