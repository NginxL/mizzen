/**
 * The Verification Timeline implementation: entry projection, public and staff filtering, both gap codes, every
 * diagnostic, deterministic ordering, the JSONL header, and HTML escaping. The checked-in `timeline.jsonl` and
 * `timeline.html` are the exact bytes the public fixture case must produce.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { TraceDocument } from "../src/contracts/trace.ts";
import type {
  VerificationTimelineAccess,
  VerificationTimelineInput,
  VerificationTimelineProblem,
} from "../src/contracts/verification-timeline.ts";
import { canonicalJson } from "../src/data/canonical.ts";
import { taskSnapshot } from "../src/tasks/snapshot.ts";
import { TraceRecorder } from "../src/trace/record.ts";
import {
  buildVerificationTimeline,
  verificationTimelineHtml,
  verificationTimelineJsonl,
} from "../src/trace/verification-timeline.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/verification-timeline/", import.meta.url));

interface Case {
  readonly id: string;
  readonly trace: string;
  readonly audience: readonly string[];
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as {
  readonly access: readonly VerificationTimelineAccess[];
  readonly cases: readonly Case[];
};

/** One input the fixture names by id. */
function inputOf(id: string): VerificationTimelineInput {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === id);
  assert.ok(entry !== undefined, id);
  return {
    version: 1,
    trace: JSON.parse(readFileSync(join(DIR, entry.trace), "utf8")) as TraceDocument,
    access: EXPECTED.access,
    audience: entry.audience,
  };
}

/** One built timeline, requiring the input to pass. */
function timelineOf(id: string): NonNullable<ReturnType<typeof buildVerificationTimeline>["timeline"]> {
  const result = buildVerificationTimeline(inputOf(id));
  assert.deepEqual(result.problems, [], id);
  assert.ok(result.timeline, id);
  return result.timeline;
}

/** The stable codes of a problem list. */
function codes(problems: readonly VerificationTimelineProblem[]): readonly string[] {
  return problems.map((problem) => problem.code);
}

/** A trace with no result, used to reach the HTML escaping paths. */
function noisyTrace(): TraceDocument {
  const recorder = new TraceRecorder({
    task: { id: "e".repeat(64), goal: '<script>alert("goal")</script>' },
    snapshot: taskSnapshot({
      content: "a".repeat(64),
      data: "b".repeat(64),
      config: "c".repeat(64),
      tooling: "d".repeat(64),
    }),
  });
  recorder.append({
    stage: "handoff",
    kind: "tool",
    capability: 'publish.<img src=x onerror="alert(1)">',
    status: "ok",
    input: { page: "docs/release.md" },
    result: null,
  });
  recorder.append({
    stage: "decision",
    kind: "approval",
    capability: "publish.approve",
    status: "refused",
    input: { page: "docs/release.md" },
    reason: "<b>not approved</b>",
    policy: 'policy.<svg onload="x">',
  });
  return recorder.document();
}

test("the public timeline carries every entry, both gaps, and the filtered references", () => {
  const timeline = timelineOf("public");
  assert.equal(timeline.version, 1);
  assert.equal(timeline.format, "mizzen-verification-timeline");
  assert.equal(timeline.task.goal, "Publish the release note with evidence");
  assert.equal(timeline.withheld, 3);
  assert.equal(timeline.complete, false);
  assert.deepEqual(timeline.entries.map((entry) => entry.sequence), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(timeline.entries.map((entry) => entry.kind), [
    "event",
    "event",
    "change",
    "check",
    "check",
    "check",
    "approval",
    "approval",
    "publish",
    "publish",
    "event",
    "event",
  ]);
  assert.deepEqual(timeline.gaps, [
    {
      sequence: 5,
      kind: "check",
      code: "verification-timeline.missing-receipt",
      message: 'The result "checks/missing.txt" has no trace receipt; record the receipt that backs it instead of publishing an unbacked result.',
    },
    {
      sequence: 6,
      kind: "approval",
      code: "verification-timeline.invalid-approval",
      message: 'The approval at sequence 6 ended "refused"; a valid approval has status "ok".',
    },
  ]);
  assert.equal(timeline.entries[4]?.result, undefined);
  assert.equal(timeline.entries[4]?.file, undefined);
  assert.equal(timeline.entries[5]?.receipt, undefined);
  assert.equal(timeline.entries[9]?.result, undefined);
  assert.equal(timeline.entries[10]?.status, "refused");
});

test("the staff reader sees the staff check and file but still never the private publish proposal", () => {
  const timeline = timelineOf("staff");
  assert.equal(timeline.withheld, 1);
  assert.deepEqual(timeline.audience, ["staff"]);
  assert.equal(timeline.entries[4]?.result, "checks/staff-links.txt");
  assert.equal(timeline.entries[4]?.file, "docs/internal/release.md");
  assert.equal(timeline.entries[4]?.gap?.code, "verification-timeline.missing-receipt");
  assert.equal(timeline.entries[9]?.result, undefined);
  assert.equal(verificationTimelineJsonl(timeline).includes("publish/staff.json"), false);
  assert.equal(verificationTimelineHtml(timeline).includes("docs/internal/release.md"), true);
});

test("a clean run is complete and every result names its receipt", () => {
  const timeline = timelineOf("clean");
  assert.equal(timeline.complete, true);
  assert.deepEqual(timeline.gaps, []);
  assert.equal(timeline.withheld, 0);
  for (const entry of timeline.entries) {
    if (entry.result === undefined) continue;
    assert.match(entry.receipt ?? "", /^[0-9a-f]{64}$/u);
  }
});

test("the build refuses a malformed input with one positioned problem per fault", () => {
  const trace = inputOf("public").trace;
  const cases: readonly [string, unknown, string][] = [
    ["not an object", 1, "verification-timeline.version"],
    ["wrong version", { version: 2, trace }, "verification-timeline.version"],
    ["unknown key", { version: 1, trace, prompt: "chain of thought" }, "verification-timeline.unknown-key"],
    ["access is not a list", { version: 1, trace, access: {} }, "verification-timeline.access"],
    ["access entry is not an object", { version: 1, trace, access: ["public"] }, "verification-timeline.access"],
    [
      "access entry has an unknown key",
      { version: 1, trace, access: [{ reference: "a.txt", visibility: "public", audience: [] }] },
      "verification-timeline.unknown-key",
    ],
    ["access entry has no reference", { version: 1, trace, access: [{ visibility: "public" }] }, "verification-timeline.access"],
    [
      "access entry has a local path",
      { version: 1, trace, access: [{ reference: "/Users/armin/secret", visibility: "public" }] },
      "verification-timeline.access",
    ],
    ["access entry has no visibility", { version: 1, trace, access: [{ reference: "a.txt" }] }, "verification-timeline.visibility"],
    [
      "access entry has an unknown visibility",
      { version: 1, trace, access: [{ reference: "a.txt", visibility: "team" }] },
      "verification-timeline.visibility",
    ],
    [
      "access entry repeats a reference",
      {
        version: 1,
        trace,
        access: [
          { reference: "a.txt", visibility: "public" },
          { reference: "a.txt", visibility: "private" },
        ],
      },
      "verification-timeline.duplicate-access",
    ],
    ["audience is not a list", { version: 1, trace, audience: "staff" }, "verification-timeline.audience"],
    ["audience names an empty value", { version: 1, trace, audience: [""] }, "verification-timeline.audience"],
  ];
  for (const [name, input, code] of cases) {
    const result = buildVerificationTimeline(input as VerificationTimelineInput);
    assert.equal(result.timeline, undefined, name);
    assert.ok(codes(result.problems).includes(code), `${name}: ${codes(result.problems).join(",")}`);
  }
});

test("a trace that does not parse is refused at the trace path and keeps the trace code", () => {
  const unsafe = JSON.parse(readFileSync(join(DIR, "unsafe-trace.json"), "utf8")) as TraceDocument;
  const result = buildVerificationTimeline({ version: 1, trace: unsafe });
  assert.equal(result.timeline, undefined);
  assert.deepEqual(codes(result.problems), ["verification-timeline.trace"]);
  assert.equal(result.problems[0]?.path.startsWith("/trace/events/0/result"), true);
  assert.match(result.problems[0]?.message ?? "", /^trace\.(?:reference|path): /u);
  assert.equal(result.problems[0]?.message.includes("/Users/armin"), false);
});

test("problems come back in path order, whatever the input order", () => {
  const trace = inputOf("public").trace;
  const access = [
    { reference: "/abs/one", visibility: "public" },
    { reference: "a.txt" },
    { reference: "a.txt", visibility: "public" },
    { reference: "b.txt", visibility: "team" },
  ];
  const result = buildVerificationTimeline({ version: 1, trace, access: access as unknown as readonly VerificationTimelineAccess[] });
  const paths = result.problems.map((problem) => problem.path);
  assert.ok(paths.length >= 3);
  assert.deepEqual(paths, [...paths].sort());
});

test("the same input in another access order and with a repeated audience gives the same bytes", () => {
  const first = inputOf("staff");
  const second: VerificationTimelineInput = {
    ...first,
    access: [...(first.access ?? [])].reverse(),
    audience: ["staff", "staff"],
  };
  const a = buildVerificationTimeline(first).timeline!;
  const b = buildVerificationTimeline(second).timeline!;
  assert.equal(verificationTimelineJsonl(a), verificationTimelineJsonl(b));
  assert.equal(verificationTimelineHtml(a), verificationTimelineHtml(b));
});

test("the JSONL header comes first, every line is canonical, and the file ends with one LF", () => {
  const text = verificationTimelineJsonl(timelineOf("public"));
  assert.equal(text.endsWith("\n"), true);
  assert.equal(text.endsWith("\n\n"), false);
  const lines = text.trimEnd().split("\n");
  assert.equal(lines.length, 13);
  for (const line of lines) assert.equal(canonicalJson(JSON.parse(line)), line);
  const header = JSON.parse(lines[0]!) as Record<string, unknown>;
  assert.equal(header.kind, "timeline");
  assert.equal(header.complete, false);
  assert.equal(header.withheld, 3);
  assert.deepEqual(header.gaps, timelineOf("public").gaps);
  const entry = JSON.parse(lines[1]!) as Record<string, unknown>;
  assert.equal(entry.kind, "event");
  assert.equal(entry.sequence, 0);
});

test("the HTML escapes every recorded value and shows each gap", () => {
  const result = buildVerificationTimeline({ version: 1, trace: noisyTrace() });
  assert.deepEqual(result.problems, []);
  const html = verificationTimelineHtml(result.timeline!);
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("&lt;script&gt;"), true);
  assert.equal(html.includes("<img"), false);
  assert.equal(html.includes("&lt;img"), true);
  assert.equal(html.includes("<b>not approved</b>"), false);
  assert.equal(html.includes("&lt;b&gt;not approved&lt;/b&gt;"), true);
  assert.equal(html.includes("data-code=\"verification-timeline.invalid-approval\""), true);
  assert.equal(html.includes("gap"), true);
});

test("every recorded event becomes one entry, including refusals and handoffs", () => {
  const timeline = timelineOf("public");
  const trace = inputOf("public").trace;
  assert.equal(timeline.entries.length, trace.events.length);
  assert.deepEqual(timeline.entries.map((entry) => entry.capability), trace.events.map((event) => event.capability));
});

test("a withheld result is not reported as a missing receipt", () => {
  const timeline = timelineOf("public");
  const restricted = timeline.entries.find((entry) => entry.sequence === 4);
  assert.ok(restricted !== undefined);
  assert.equal(restricted.gap, undefined);
  assert.equal(restricted.status, "failed");
});

test("the checked-in public JSONL and HTML are the exact bytes", () => {
  const timeline = timelineOf("public");
  assert.equal(verificationTimelineJsonl(timeline), readFileSync(join(DIR, "timeline.jsonl"), "utf8"));
  assert.equal(verificationTimelineHtml(timeline), readFileSync(join(DIR, "timeline.html"), "utf8"));
});
