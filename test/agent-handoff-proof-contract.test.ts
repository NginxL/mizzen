/**
 * The Agent Handoff Proof contract, checked against the trace fixture the implementation and the installed case read.
 * The public case keeps a staff-only check and file and a private diff out of the proof; the staff case reads the
 * check and file but never the private diff. Every expected summary value is derived from the trace and the access
 * list here, so the fixture cannot quietly drift from the contract.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { AgentHandoffAccess } from "../src/contracts/agent-handoff.ts";
import type { TraceDocument, TraceReceipt } from "../src/contracts/trace.ts";
import { AGENT_HANDOFF_VERSION } from "../src/contracts/version.ts";
import { visibleTo } from "../src/permissions/visibility.ts";
import { parseTrace } from "../src/trace/parse.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/agent-handoff-proof/", import.meta.url));

interface Case {
  readonly id: string;
  readonly audience: readonly string[];
  readonly withheld: number;
  readonly state: string;
  readonly change: readonly string[];
  readonly evidence: readonly string[];
  readonly checks: readonly { readonly sequence: number; readonly capability: string; readonly status: string; readonly result?: string }[];
  readonly remaining: readonly { readonly sequence: number; readonly capability: string; readonly status: string; readonly reason?: string }[];
  readonly receipts: readonly string[];
  readonly withheldEvents: readonly number[];
}

interface Expected {
  readonly version: number;
  readonly trace: string;
  readonly access: readonly AgentHandoffAccess[];
  readonly cases: readonly Case[];
  readonly failures: readonly { readonly id: string; readonly trace: string; readonly audience: readonly string[]; readonly codes: readonly string[] }[];
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as Expected;
const CHANGE_KINDS: readonly TraceReceipt["kind"][] = ["patch", "proof", "diff"];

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

/** A reference as the reader sees it: every audience the rule names must be held. */
function reader(access: readonly AgentHandoffAccess[]): (reference: string) => boolean {
  const rules = new Map(access.map((entry) => [entry.reference, entry.visibility]));
  return (reference) => visibleTo(rules.get(reference), []);
}

/** One case's reader. */
function readerFor(entry: Case): (reference: string) => boolean {
  const rules = new Map(EXPECTED.access.map((access) => [access.reference, access.visibility]));
  return (reference) => visibleTo(rules.get(reference), entry.audience);
}

/** How many references this reader cannot see, counted per occurrence in the trace. */
function withheldOf(trace: TraceDocument, visible: (reference: string) => boolean): number {
  let count = 0;
  for (const event of trace.events) {
    if (event.result !== null && !visible(event.result)) count += 1;
    if (event.file !== undefined && !visible(event.file)) count += 1;
    for (const key of ["pack", "patch", "transaction", "diff"] as const) {
      const reference = event.links?.[key];
      if (reference !== undefined && !visible(reference)) count += 1;
    }
  }
  for (const receipt of trace.receipts) if (!visible(receipt.reference)) count += 1;
  return count;
}

test("the fixture is versioned and the trace passes the trace contract", () => {
  assert.equal(EXPECTED.version, AGENT_HANDOFF_VERSION);
  assert.equal(AGENT_HANDOFF_VERSION, 1);
  const trace = traceOf(EXPECTED.trace);
  assert.equal(trace.task.goal, "Add the upgrade note to the install guide");
  assert.equal(trace.events.length, 6);
  assert.deepEqual(trace.receipts.map((receipt) => receipt.kind), ["pack", "proof", "verification", "diff"]);
  assert.equal(trace.events.at(-1)?.status, "ok");
  const nonOk = trace.events.filter((event) => event.status !== "ok").map((event) => event.sequence);
  assert.deepEqual(nonOk, [4]);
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
  assert.equal(EXPECTED.access.some((entry) => entry.visibility === "public"), true);
});

test("each case derives its change, evidence, checks, remaining work, and withheld count from the trace", () => {
  const trace = traceOf(EXPECTED.trace);
  assert.ok(EXPECTED.cases.length >= 2);
  for (const entry of EXPECTED.cases) {
    const visible = readerFor(entry);
    assert.equal(withheldOf(trace, visible), entry.withheld, entry.id);
    assert.equal(trace.events.at(-1)?.status, entry.state, entry.id);

    assert.deepEqual(
      trace.receipts.filter((receipt) => visible(receipt.reference)).map((receipt) => receipt.reference),
      entry.receipts,
      entry.id,
    );
    assert.deepEqual(
      trace.receipts
        .filter((receipt) => CHANGE_KINDS.includes(receipt.kind) && visible(receipt.reference))
        .map((receipt) => receipt.reference),
      entry.change,
      entry.id,
    );
    const evidence = new Set<string>([
      ...trace.receipts.filter((receipt) => visible(receipt.reference)).map((receipt) => receipt.reference),
      ...trace.events.flatMap((event) => (event.result === null || !visible(event.result) ? [] : [event.result])),
    ]);
    assert.deepEqual([...evidence].sort(), entry.evidence, entry.id);

    const checks = trace.events
      .filter((event) => event.kind === "verify")
      .map((event) => ({
        sequence: event.sequence,
        capability: event.capability,
        status: event.status,
        ...(event.result === null || !visible(event.result) ? {} : { result: event.result }),
      }));
    assert.deepEqual(checks, entry.checks, entry.id);

    const remaining = trace.events
      .filter((event) => event.status !== "ok")
      .map((event) => ({
        sequence: event.sequence,
        capability: event.capability,
        status: event.status,
        ...(event.reason === undefined ? {} : { reason: event.reason }),
      }));
    assert.deepEqual(remaining, entry.remaining, entry.id);

    const withheldEvents = trace.events
      .filter((event) => event.result !== null && !visible(event.result))
      .map((event) => event.sequence);
    assert.deepEqual(withheldEvents, entry.withheldEvents, entry.id);
  }
});

test("the public reader never sees the staff check, the staff page, or the private diff", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "public");
  assert.ok(entry !== undefined);
  const visible = readerFor(entry);
  for (const reference of ["checks/staff-links.txt", "docs/internal/upgrade.md", "diffs/internal-upgrade.diff"]) {
    assert.equal(visible(reference), false, reference);
  }
  const serialized = JSON.stringify({ change: entry.change, evidence: entry.evidence, checks: entry.checks });
  for (const reference of ["checks/staff-links.txt", "docs/internal/upgrade.md", "diffs/internal-upgrade.diff"]) {
    assert.equal(serialized.includes(reference), false, reference);
  }
  const staff = EXPECTED.cases.find((candidate) => candidate.id === "staff");
  assert.ok(staff !== undefined);
  assert.equal(readerFor(staff)("checks/staff-links.txt"), true);
  assert.equal(readerFor(staff)("diffs/internal-upgrade.diff"), false);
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
  for (const name of [EXPECTED.trace, ...EXPECTED.failures.map((failure) => failure.trace)]) {
    assert.doesNotMatch(name, /[/\\]|^\.\.?$/u, name);
    assert.match(name, /\.json$/u, name);
  }
  assert.equal(reader(EXPECTED.access)("upgrade.proof.json"), true);
});
