/**
 * The Unknown Evidence Map contract, checked against the two fixture snapshots the implementation and the installed
 * case read. The baseline has five public unknowns and one withheld one; the current snapshot resolves two only through
 * verified evidence, keeps a failed and a missing record open, adds one, removes one, and changes one. The failure cases
 * pin the positioned duplicate and the unknown public id.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { EvidenceState } from "../src/contracts/evidence.ts";
import type { KnowledgeScope, KnowledgeScopeKind } from "../src/contracts/knowledge.ts";
import type { SourcePos } from "../src/contracts/source.ts";
import type { UnknownEvidenceInput, UnknownEvidenceReasonCode, UnknownEvidenceStatus } from "../src/contracts/unknown-evidence.ts";
import { UNKNOWN_EVIDENCE_MAP_VERSION } from "../src/contracts/version.ts";
import { readEvidenceVocabulary } from "../src/evidence/vocabulary.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/unknown-evidence-map/", import.meta.url));

interface ExpectedUnknown {
  readonly id: string;
  readonly status: UnknownEvidenceStatus;
  readonly neededEvidence: string;
  readonly evidenceState: EvidenceState;
}

interface ExpectedChange {
  readonly id: string;
  readonly change: string;
  readonly from?: UnknownEvidenceStatus;
  readonly to?: UnknownEvidenceStatus;
}

interface ExpectedCase {
  readonly id: string;
  readonly input?: string;
  readonly baseline?: string;
  readonly current?: string;
  readonly report: boolean;
  readonly snapshot?: string;
  readonly counts?: { readonly unknowns: number; readonly open: number; readonly resolved: number; readonly withheld: number };
  readonly unknowns?: readonly ExpectedUnknown[];
  readonly withheld?: number;
  readonly changes?: readonly ExpectedChange[];
  readonly stable?: readonly string[];
  readonly codes: readonly string[];
  readonly paths: readonly string[];
  readonly pos?: SourcePos;
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly ExpectedCase[];
};

const REASONS: readonly UnknownEvidenceReasonCode[] = ["unknown", "unsupported", "documentation-gap", "review-required"];
const SCOPE_KINDS: readonly KnowledgeScopeKind[] = ["surface", "behavior", "platform", "version"];

/** Reads one checked-in input. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** The evidence state of every needed id the public unknowns name. */
function statesOf(input: UnknownEvidenceInput): ReadonlyMap<string, EvidenceState> {
  const publicIds = new Set(input.public);
  const required = input.unknowns.filter((unknown) => publicIds.has(unknown.id)).map((unknown) => unknown.neededEvidence);
  const report = readEvidenceVocabulary({
    snapshot: input.snapshot,
    asOf: input.asOf,
    maxAgeDays: input.maxAgeDays,
    required,
    entries: input.evidence,
  });
  return new Map(report.records.map((record) => [record.id, record.status]));
}

/** A repository-relative path with 1-based inclusive positions. */
function validSpan(span: SourcePos): boolean {
  if (span.file === "" || span.file.startsWith("/") || span.file.includes("\\")) return false;
  if (span.file.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) return false;
  if (![span.line, span.column, span.endLine, span.endColumn].every((value) => Number.isInteger(value) && value >= 1)) return false;
  return span.endLine > span.line || (span.endLine === span.line && span.endColumn >= span.column);
}

/** The definition an entry is reconciled by, without its evidence state. */
function definition(unknown: UnknownEvidenceInput["unknowns"][number]): string {
  const scope: readonly KnowledgeScope[] = [...unknown.scope].sort(
    (a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0),
  );
  return JSON.stringify({ source: unknown.source, scope, reason: unknown.reason, neededEvidence: unknown.neededEvidence });
}

test("the fixture is versioned and every input names a snapshot, a fixed day, and valid entries", () => {
  assert.equal(EXPECTED.version, UNKNOWN_EVIDENCE_MAP_VERSION);
  assert.equal(UNKNOWN_EVIDENCE_MAP_VERSION, 1);
  for (const entry of EXPECTED.cases) {
    if (entry.input === undefined) continue;
    const input = fixture<UnknownEvidenceInput>(entry.input);
    assert.equal(input.version, 1, entry.id);
    assert.notEqual(input.snapshot.trim(), "", entry.id);
    assert.match(input.asOf, /^\d{4}-\d{2}-\d{2}$/u, entry.id);
    assert.ok(Number.isInteger(input.maxAgeDays) && input.maxAgeDays >= 0, entry.id);
    const ids = input.unknowns.map((unknown) => unknown.id);
    if (entry.report) {
      assert.equal(new Set(ids).size, ids.length, `${entry.id} unknown ids are unique`);
      assert.equal(new Set(input.public).size, input.public.length, `${entry.id} public ids are unique`);
      assert.ok(input.public.every((id) => ids.includes(id)), `${entry.id} public ids exist`);
    }
    for (const unknown of input.unknowns) {
      assert.ok(validSpan(unknown.source), `${entry.id} ${unknown.id} source`);
      assert.notEqual(unknown.neededEvidence.trim(), "", `${entry.id} ${unknown.id} needs evidence`);
      assert.ok(REASONS.includes(unknown.reason.code), `${entry.id} ${unknown.id} reason code`);
      assert.notEqual(unknown.reason.message.trim(), "", `${entry.id} ${unknown.id} reason message`);
      for (const scope of unknown.scope) {
        assert.ok(SCOPE_KINDS.includes(scope.kind), `${entry.id} ${unknown.id} scope kind`);
        assert.notEqual(scope.value.trim(), "", `${entry.id} ${unknown.id} scope value`);
      }
    }
  }
});

test("each public unknown resolves only through a verified record for its snapshot", () => {
  for (const entry of EXPECTED.cases) {
    if (!entry.report || entry.input === undefined) continue;
    const input = fixture<UnknownEvidenceInput>(entry.input);
    const states = statesOf(input);
    const expected = entry.unknowns ?? [];
    assert.deepEqual(expected.map((unknown) => unknown.id), [...input.public].sort(), `${entry.id} public ids`);
    for (const unknown of expected) {
      assert.equal(states.get(unknown.neededEvidence), unknown.evidenceState, `${entry.id} ${unknown.id} state`);
      assert.equal(unknown.status, unknown.evidenceState === "verified" ? "resolved" : "open", `${entry.id} ${unknown.id} status`);
    }
    const resolved = expected.filter((unknown) => unknown.status === "resolved").length;
    assert.deepEqual(entry.counts, {
      unknowns: expected.length,
      open: expected.length - resolved,
      resolved,
      withheld: input.unknowns.length - input.public.length,
    }, `${entry.id} counts`);
    assert.equal(entry.withheld, input.unknowns.length - input.public.length, `${entry.id} withheld`);
  }
});

test("the two snapshots reconcile with one added, one removed, one changed, one resolved, and two stable entries", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "reconciliation");
  assert.ok(entry?.baseline !== undefined && entry.current !== undefined && entry.changes !== undefined && entry.stable !== undefined);
  const baselineInput = fixture<UnknownEvidenceInput>(entry.baseline);
  const currentInput = fixture<UnknownEvidenceInput>(entry.current);
  const baselineReport = EXPECTED.cases.find((candidate) => candidate.input === entry.baseline && candidate.report);
  const currentReport = EXPECTED.cases.find((candidate) => candidate.input === entry.current && candidate.report);
  assert.ok(baselineReport?.unknowns !== undefined && currentReport?.unknowns !== undefined);

  const earlier = new Map(baselineInput.unknowns
    .filter((unknown) => baselineInput.public.includes(unknown.id))
    .map((unknown) => [unknown.id, unknown]));
  const later = new Map(currentInput.unknowns
    .filter((unknown) => currentInput.public.includes(unknown.id))
    .map((unknown) => [unknown.id, unknown]));
  const before = new Map(baselineReport.unknowns.map((unknown) => [unknown.id, unknown]));
  const after = new Map(currentReport.unknowns.map((unknown) => [unknown.id, unknown]));

  const changes: ExpectedChange[] = [];
  const stable: string[] = [];
  for (const [id, unknown] of later) {
    const earlierUnknown = earlier.get(id);
    const beforeStatus = before.get(id)?.status;
    const afterStatus = after.get(id)?.status;
    assert.ok(afterStatus !== undefined);
    if (earlierUnknown === undefined || beforeStatus === undefined) {
      changes.push({ id, change: "added", to: afterStatus });
    } else if (definition(earlierUnknown) !== definition(unknown)) {
      changes.push({ id, change: "changed", from: beforeStatus, to: afterStatus });
    } else if (beforeStatus === "open" && afterStatus === "resolved") {
      changes.push({ id, change: "resolved", from: beforeStatus, to: afterStatus });
    } else if (beforeStatus === "resolved" && afterStatus === "open") {
      changes.push({ id, change: "reopened", from: beforeStatus, to: afterStatus });
    } else {
      stable.push(id);
      assert.equal(beforeStatus, afterStatus, `${id} stays stable`);
    }
  }
  for (const [id, status] of before) {
    if (later.has(id)) continue;
    changes.push({ id, change: "removed", from: status.status });
  }
  changes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  stable.sort();
  assert.deepEqual(entry.changes, changes);
  assert.deepEqual(entry.stable, stable);
});

test("every failure case names a stable code, a JSON Pointer, and a position when it has one", () => {
  for (const entry of EXPECTED.cases) {
    if (entry.report || entry.input === undefined) continue;
    assert.ok(entry.codes.length > 0, `${entry.id} names why it failed`);
    assert.equal(entry.codes.length, entry.paths.length, `${entry.id} points at each code`);
    for (const code of entry.codes) assert.match(code, /^unknown-evidence\./u, `${entry.id} code`);
    if (entry.pos === undefined || entry.input === undefined) continue;
    const input = fixture<UnknownEvidenceInput>(entry.input);
    assert.deepEqual(input.unknowns[1]?.source, entry.pos, `${entry.id} positions the second source`);
  }
});

test("the duplicate fixture keeps the second source and the unknown-public fixture names the public index", () => {
  const duplicate = EXPECTED.cases.find((candidate) => candidate.id === "duplicate-unknown");
  assert.deepEqual(duplicate?.codes, ["unknown-evidence.duplicate-unknown"]);
  assert.deepEqual(duplicate?.paths, ["/unknowns/1/id"]);
  assert.deepEqual(duplicate?.pos, { file: "docs/install.md", line: 9, column: 1, endLine: 9, endColumn: 32 });
  const unknown = EXPECTED.cases.find((candidate) => candidate.id === "unknown-public");
  assert.deepEqual(unknown?.codes, ["unknown-evidence.unknown-public"]);
  assert.deepEqual(unknown?.paths, ["/public/1"]);
});
