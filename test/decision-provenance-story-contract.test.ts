/**
 * The Decision Provenance Story contract, checked against the fixture records the implementation and the installed case
 * read. The chain case is a real supersession history, the missing case removes its oldest record, and the private case
 * keeps a private record's text back and withholds a staff record entirely. A story step is never invented: an id with
 * no record stays `missing`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { DecisionProvenanceDiffField, DecisionProvenanceStepState } from "../src/contracts/decision-provenance.ts";
import type { DecisionRecord } from "../src/contracts/decisions.ts";
import { DECISION_PROVENANCE_VERSION } from "../src/contracts/version.ts";
import { applyLifecycle } from "../src/decisions/lifecycle.ts";
import { parseDecision } from "../src/decisions/parse.ts";
import { isVisible } from "../src/decisions/public.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/decision-provenance-story/", import.meta.url));

interface Case {
  readonly id: string;
  readonly decision: string;
  readonly records: readonly string[];
  readonly complete: boolean;
  readonly steps: readonly string[];
  readonly states: readonly DecisionProvenanceStepState[];
  readonly gaps?: readonly string[];
  readonly codes?: readonly string[];
  readonly redacted?: readonly string[];
  readonly diff?: Readonly<Record<string, readonly DecisionProvenanceDiffField[]>>;
  readonly story?: string;
  readonly html?: string;
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly Case[];
};

const SECTIONS: readonly DecisionProvenanceDiffField[] = ["status", "context", "decision", "rationale", "alternative", "link", "evidence"];

/** Reads one checked-in record and requires it to parse cleanly. */
function record(file: string): DecisionRecord {
  const parsed = parseDecision(readFileSync(join(DIR, file), "utf8"), { file });
  assert.deepEqual(parsed.diagnostics, [], file);
  assert.ok(parsed.record, file);
  return parsed.record;
}

/** The records of one case, with `supersededBy` filled the way the story reads them. */
function recordsOf(entry: Case): readonly DecisionRecord[] {
  return applyLifecycle(entry.records.map(record)).records;
}

test("the fixture is versioned and every record parses without a diagnostic", () => {
  assert.equal(EXPECTED.version, DECISION_PROVENANCE_VERSION);
  assert.equal(DECISION_PROVENANCE_VERSION, 1);
  assert.ok(EXPECTED.cases.length >= 3);
  for (const entry of EXPECTED.cases) {
    assert.notEqual(entry.decision.trim(), "", entry.id);
    assert.ok(entry.records.length > 0, entry.id);
    for (const file of entry.records) record(file);
  }
});

test("the chain case names a real supersession history and the semantic fields the story must diff", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "chain");
  assert.ok(entry?.diff !== undefined);
  const records = recordsOf(entry);
  const byId = new Map(records.map((item) => [item.id, item]));
  assert.equal(byId.get("ADR-0001")?.supersededBy.join(","), "ADR-0002");
  assert.equal(byId.get("ADR-0002")?.supersededBy.join(","), "ADR-0003");
  assert.deepEqual(byId.get("ADR-0003")?.supersedes, ["ADR-0002"]);
  assert.equal(entry.complete, true);
  assert.deepEqual([...entry.steps].sort(), entry.steps, "the timeline is oldest first");
  for (const id of entry.steps) assert.ok(byId.has(id), `${id} is a record in the chain`);
  for (const [id, fields] of Object.entries(entry.diff)) {
    assert.ok(byId.has(id), `${id} is in the chain`);
    assert.ok(fields.length > 0, `${id} names at least one change`);
    for (const field of fields) assert.ok(SECTIONS.includes(field), `${field} is a diff field`);
    assert.ok(fields.includes("decision") && fields.includes("rationale"), `${id} compares the decision and its rationale`);
  }
});

test("the missing case keeps an explicit step for the removed record and positions the gap", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "missing");
  assert.ok(entry?.gaps !== undefined && entry.codes !== undefined);
  const records = recordsOf(entry);
  const byId = new Map(records.map((item) => [item.id, item]));
  assert.equal(byId.has("ADR-0001"), false, "the oldest record is removed");
  assert.deepEqual(entry.steps, ["ADR-0001", "ADR-0002", "ADR-0003"]);
  assert.deepEqual(entry.states, ["missing", "present", "present"]);
  assert.deepEqual(entry.gaps, ["ADR-0001"]);
  assert.deepEqual(entry.codes, ["decision-provenance.missing"]);
  const namer = byId.get("ADR-0002");
  assert.deepEqual(namer?.supersedes, ["ADR-0001"]);
  assert.equal(namer?.span.file, "records/ADR-0002.md");
});

test("the private case redacts one record's text and withholds a staff record entirely", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "private");
  assert.ok(entry?.redacted !== undefined && entry.gaps !== undefined);
  const records = recordsOf(entry);
  const byId = new Map(records.map((item) => [item.id, item]));
  const privateRecord = byId.get("ADR-0004");
  const staffRecord = byId.get("ADR-0005");
  assert.ok(privateRecord !== undefined && staffRecord !== undefined);
  assert.equal(privateRecord.public, false);
  assert.equal(privateRecord.rationale?.text, "private-reason-44");
  assert.equal(isVisible(privateRecord, undefined), true);
  assert.equal(isVisible(staffRecord, undefined), false);
  assert.deepEqual(staffRecord.audience, ["staff"]);
  assert.deepEqual(entry.redacted, ["ADR-0004"]);
  assert.deepEqual(entry.gaps, ["ADR-0005"]);
  assert.deepEqual(entry.codes, ["decision-provenance.withheld"]);
  assert.equal(entry.complete, false);
});

test("every authored story and HTML name stays in the fixture folder", () => {
  for (const entry of EXPECTED.cases) {
    for (const name of [entry.story, entry.html]) {
      if (name === undefined) continue;
      assert.doesNotMatch(name, /[/\\]|^\.\.?$/u, `${entry.id} names a file, not a path`);
      assert.match(name, /\.(?:json|html)$/u, `${entry.id} names a readable artifact`);
    }
  }
});
