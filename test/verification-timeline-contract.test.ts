/**
 * The Verification Timeline contract, checked against the trace fixtures the implementation and the installed case read.
 * The public case keeps a staff-only check and file and a private publish proposal out of the timeline; the staff case
 * reads the check and file but never the private proposal. Every expected entry, gap, and withheld count is derived
 * from the trace and the access list here, so the fixture cannot drift from the contract.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { TraceDocument, TraceEvent } from "../src/contracts/trace.ts";
import type { VerificationTimelineAccess, VerificationTimelineEntryKind } from "../src/contracts/verification-timeline.ts";
import { VERIFICATION_TIMELINE_VERSION } from "../src/contracts/version.ts";
import { visibleTo } from "../src/permissions/visibility.ts";
import { parseTrace } from "../src/trace/parse.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/verification-timeline/", import.meta.url));

interface ExpectedEntry {
  readonly sequence: number;
  readonly kind: VerificationTimelineEntryKind;
  readonly status: string;
  readonly result?: string;
}

interface ExpectedCase {
  readonly id: string;
  readonly trace: string;
  readonly audience: readonly string[];
  readonly withheld: number;
  readonly complete: boolean;
  readonly entries: readonly ExpectedEntry[];
  readonly gaps: readonly { readonly sequence: number; readonly code: string }[];
}

interface Expected {
  readonly version: number;
  readonly trace: string;
  readonly cleanTrace: string;
  readonly access: readonly VerificationTimelineAccess[];
  readonly cases: readonly ExpectedCase[];
  readonly failures: readonly { readonly id: string; readonly trace: string; readonly audience: readonly string[]; readonly codes: readonly string[] }[];
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as Expected;
const LINK_KEYS = ["pack", "patch", "transaction", "diff"] as const;

/** Reads one checked-in file from this fixture folder. */
function text(file: string): string {
  return readFileSync(join(DIR, file), "utf8");
}

/** Parses one checked-in trace and requires it to pass. */
function traceOf(file: string): TraceDocument {
  const parsed = parseTrace(JSON.parse(text(file)));
  assert.deepEqual(parsed.problems, [], file);
  assert.ok(parsed.trace, file);
  return parsed.trace;
}

/** What one recorded event contributes to the timeline. */
function kindOf(event: TraceEvent): VerificationTimelineEntryKind {
  if (event.kind === "edit") return "change";
  if (event.kind === "verify") return "check";
  if (event.kind === "approval") return "approval";
  if (event.kind === "tool" && event.capability.startsWith("publish")) return "publish";
  return "event";
}

/** One case's reader. */
function readerFor(entry: ExpectedCase): (reference: string) => boolean {
  const rules = new Map(EXPECTED.access.map((access) => [access.reference, access.visibility]));
  return (reference) => visibleTo(rules.get(reference), entry.audience);
}

/** How many references this reader cannot see, counted per occurrence in the trace. */
function withheldOf(trace: TraceDocument, visible: (reference: string) => boolean): number {
  let count = 0;
  for (const event of trace.events) {
    if (event.result !== null && !visible(event.result)) count += 1;
    if (event.file !== undefined && !visible(event.file)) count += 1;
    for (const key of LINK_KEYS) {
      const reference = event.links?.[key];
      if (reference !== undefined && !visible(reference)) count += 1;
    }
  }
  for (const receipt of trace.receipts) if (!visible(receipt.reference)) count += 1;
  return count;
}

/** The receipt that backs one visible result, or `undefined`. */
function receiptFor(trace: TraceDocument, result: string | null, visible: (reference: string) => boolean): string | undefined {
  if (result === null || !visible(result)) return undefined;
  return trace.receipts.find((receipt) => receipt.reference === result && visible(receipt.reference))?.id;
}

test("the fixture is versioned and both traces pass the trace contract", () => {
  assert.equal(EXPECTED.version, VERIFICATION_TIMELINE_VERSION);
  assert.equal(VERIFICATION_TIMELINE_VERSION, 1);
  const trace = traceOf(EXPECTED.trace);
  assert.equal(trace.task.goal, "Publish the release note with evidence");
  assert.equal(trace.events.length, 12);
  assert.equal(trace.receipts.length, 4);
  assert.deepEqual(trace.events.filter((event) => event.kind === "approval").map((event) => event.status), ["refused", "ok"]);
  assert.equal(trace.events.filter((event) => event.kind === "tool" && event.capability.startsWith("publish")).length, 2);

  const clean = traceOf(EXPECTED.cleanTrace);
  assert.equal(clean.events.length, 6);
  assert.equal(clean.events.every((event) => event.status === "ok"), true);
  assert.equal(clean.events.filter((event) => event.result !== null).every((event) => receiptFor(clean, event.result, () => true) !== undefined), true);
});

test("every access rule names a reference the trace carries, and no reference is listed twice", () => {
  const trace = traceOf(EXPECTED.trace);
  const references = new Set<string>([
    ...trace.receipts.map((receipt) => receipt.reference),
    ...trace.events.flatMap((event) => [
      ...(event.result === null ? [] : [event.result]),
      ...(event.file === undefined ? [] : [event.file]),
      ...Object.values(event.links ?? {}).filter((value): value is string => typeof value === "string"),
    ]),
  ]);
  const seen = new Set<string>();
  for (const entry of EXPECTED.access) {
    assert.ok(references.has(entry.reference), entry.reference);
    assert.equal(seen.has(entry.reference), false, `${entry.reference} is listed once`);
    seen.add(entry.reference);
  }
  assert.equal(EXPECTED.access.some((entry) => entry.visibility === "private"), true);
  assert.equal(EXPECTED.access.some((entry) => Array.isArray(entry.visibility)), true);
});

test("each case derives its entries, gaps, and withheld count from the trace", () => {
  assert.ok(EXPECTED.cases.length >= 3);
  for (const entry of EXPECTED.cases) {
    const trace = traceOf(entry.trace);
    const visible = readerFor(entry);
    assert.equal(withheldOf(trace, visible), entry.withheld, entry.id);

    const entries = trace.events.map((event) => ({
      sequence: event.sequence,
      kind: kindOf(event),
      status: event.status,
      ...(event.result === null || !visible(event.result) ? {} : { result: event.result }),
    }));
    assert.deepEqual(entries, entry.entries, entry.id);

    const gaps: { sequence: number; code: string }[] = [];
    for (const event of trace.events) {
      if (event.result !== null && visible(event.result) && receiptFor(trace, event.result, visible) === undefined) {
        gaps.push({ sequence: event.sequence, code: "verification-timeline.missing-receipt" });
      }
      if (event.kind === "approval" && event.status !== "ok") {
        gaps.push({ sequence: event.sequence, code: "verification-timeline.invalid-approval" });
      }
    }
    assert.deepEqual(gaps, entry.gaps, entry.id);
    assert.equal(gaps.length === 0, entry.complete, entry.id);
  }
});

test("the public reader never sees the staff check, the staff page, or the private publish proposal", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "public");
  assert.ok(entry !== undefined);
  const visible = readerFor(entry);
  for (const reference of ["checks/staff-links.txt", "docs/internal/release.md", "publish/staff.json"]) {
    assert.equal(visible(reference), false, reference);
  }
  const serialized = JSON.stringify(entry);
  for (const reference of ["checks/staff-links.txt", "docs/internal/release.md", "publish/staff.json"]) {
    assert.equal(serialized.includes(reference), false, reference);
  }
  const staff = EXPECTED.cases.find((candidate) => candidate.id === "staff");
  assert.ok(staff !== undefined);
  assert.equal(readerFor(staff)("checks/staff-links.txt"), true);
  assert.equal(readerFor(staff)("docs/internal/release.md"), true);
  assert.equal(readerFor(staff)("publish/staff.json"), false);
});

test("the unsafe trace fixture is refused with a positioned problem that does not echo the path", () => {
  const failure = EXPECTED.failures.find((candidate) => candidate.id === "unsafe-reference");
  assert.ok(failure !== undefined);
  const parsed = parseTrace(JSON.parse(text(failure.trace)));
  assert.equal(parsed.trace, undefined);
  assert.ok(parsed.problems.length > 0);
  assert.equal(parsed.problems.some((problem) => problem.path.endsWith("/result")), true);
  for (const problem of parsed.problems) {
    assert.equal(problem.message.includes("/Users/armin"), false, "the refused value is not echoed");
  }
});

test("the fixture names files in its own folder, not paths", () => {
  for (const name of [EXPECTED.trace, EXPECTED.cleanTrace, ...EXPECTED.failures.map((failure) => failure.trace)]) {
    assert.doesNotMatch(name, /[/\\]|^\.\.?$/u, name);
    assert.match(name, /\.json$/u, name);
  }
});
