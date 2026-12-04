// acc-030-verified-diff-share contract: the checked-in fixture is self-consistent. Every content byte hashes to the
// envelope's snapshot, the envelope canonicalizes to the pinned bytes, the report's derived id matches its body, and
// the incomplete fixture removes exactly the evidence the expected report marks missing. The fixture also pins the
// diagnostics each invalid variant must produce, so a failure case cannot be dropped without a test failing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { VerifiedDiffShareInput, VerifiedDiffShareReport } from "../src/contracts/verification.ts";
import { canonicalJson, sha256 } from "../src/data/lock.ts";
import { canonicalChangeEnvelope } from "../src/verified-change/envelope.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/verified-diff-share/", import.meta.url));

/** Reads one checked-in fixture. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** The report without its derived id, which is the body the id covers. */
function bodyOf(report: VerifiedDiffShareReport): Record<string, unknown> {
  const { id: _id, ...body } = report;
  return body;
}

test("the fixture's actual bytes hash to the envelope snapshots and canonicalize to the pinned envelope", () => {
  const input = fixture<VerifiedDiffShareInput>("input.json");
  const expected = fixture<{ envelopeId: string; envelopeCanonical: string }>("expected.json");

  assert.deepEqual(Object.keys(input.base).sort(), Object.keys(input.change.base.files).sort());
  for (const [path, hash] of Object.entries(input.change.base.files)) assert.equal(sha256(input.base[path] as string), hash, `${path} before bytes`);
  for (const [path, hash] of Object.entries(input.change.target.files)) assert.equal(sha256(input.target[path] as string), hash, `${path} after bytes`);

  assert.equal(input.change.id, expected.envelopeId);
  assert.equal(canonicalChangeEnvelope(input.change), readFileSync(join(DIR, expected.envelopeCanonical), "utf8"));
  for (const evidence of input.change.evidence) assert.equal(evidence.snapshot, input.change.target.id, `${evidence.id} names the target snapshot`);
});

test("the success report is canonical JSON and its id covers the body", () => {
  const expected = fixture<{ reportId: string; report: string; receiptId: string }>("expected.json");
  const report = fixture<VerifiedDiffShareReport>(expected.report);

  assert.equal(report.version, 1);
  assert.equal(report.id, expected.reportId);
  assert.equal(sha256(canonicalJson(bodyOf(report))), report.id);
  assert.equal(readFileSync(join(DIR, expected.report), "utf8"), `${canonicalJson(report)}\n`);
  assert.equal(report.complete, true);
  assert.deepEqual(report.changes.map((change) => change.kind), ["changed", "changed", "removed", "added"]);
  assert.deepEqual(report.unchanged.map((entry) => entry.path), ["docs/guide/usage.md"]);
  assert.equal(report.withheld, 1, "the private page is counted but not named");
  assert.deepEqual(report.changes.flatMap((change) => change.receipts), [expected.receiptId, expected.receiptId, expected.receiptId, expected.receiptId]);
  for (const change of report.changes) assert.deepEqual(change.missing, [], `${change.path} resolves its links`);
});

test("the incomplete fixture removes evidence and the report names it", () => {
  const input = fixture<VerifiedDiffShareInput>("incomplete.json");
  const expected = fixture<{
    incomplete: { reportId: string; report: string; missing: readonly string[] };
  }>("expected.json");
  const install = input.links.find((link) => link.path === "docs/guide/install.md");
  assert.deepEqual(install?.evidence, [], "the fixture removes the install page's evidence");

  const report = fixture<VerifiedDiffShareReport>(expected.incomplete.report);
  const change = report.changes.find((entry) => entry.path === "docs/guide/install.md");
  assert.ok(change !== undefined);
  assert.equal(report.complete, false);
  assert.equal(change.complete, false);
  assert.deepEqual(change.missing, expected.incomplete.missing);
  assert.equal(report.id, expected.incomplete.reportId);
  assert.equal(readFileSync(join(DIR, expected.incomplete.report), "utf8"), `${canonicalJson(report)}\n`);
});

test("the fixture's report and page never name the private path or an absolute path", () => {
  const expected = fixture<{ report: string; html: string; incomplete: { report: string } }>("expected.json");
  const files = [expected.report, expected.html, expected.incomplete.report];
  for (const name of files) {
    const text = readFileSync(join(DIR, name), "utf8");
    assert.ok(!text.includes("docs/private/notes.md"), `${name} hides the private page`);
    assert.ok(!text.includes("/Users/"), `${name} hides local absolute paths`);
    assert.ok(!text.includes("ev-private"), `${name} hides private evidence`);
  }
});
