// acc-030-verification-timeline: the compiled package projects the checked-in trace into the public JSONL and HTML
// bytes, keeps the staff-only check and file and the private publish proposal out of the public output, reports the
// missing receipt and refused approval as visible gaps, and replays the same event order. The package is compiled into
// a temporary folder, so this exercises what a consumer installs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { TraceDocument } from "../../src/contracts/trace.ts";
import type { VerificationTimelineAccess } from "../../src/contracts/verification-timeline.ts";
import type * as ParseModule from "../../src/trace/parse.ts";
import type * as ReplayModule from "../../src/trace/replay.ts";
import type * as TimelineModule from "../../src/trace/verification-timeline.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/verification-timeline/", import.meta.url));

interface Expected {
  readonly access: readonly VerificationTimelineAccess[];
  readonly cases: readonly { readonly id: string; readonly trace: string; readonly audience: readonly string[] }[];
}

let compiled: string;
let project: string;
let timeline: typeof TimelineModule;
let parse: typeof ParseModule;
let replay: typeof ReplayModule;
let version: number;

/** Reads one checked-in fixture from the copied project. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(project, name), "utf8")) as T;
}

/** Builds one named case with the compiled module. */
function timelineOf(id: string): NonNullable<ReturnType<typeof timeline.buildVerificationTimeline>["timeline"]> {
  const expected = fixture<Expected>("expected.json");
  const entry = expected.cases.find((candidate) => candidate.id === id);
  assert.ok(entry, id);
  const result = timeline.buildVerificationTimeline({
    version: 1,
    trace: fixture<TraceDocument>(entry.trace),
    access: expected.access,
    audience: entry.audience,
  });
  assert.deepEqual(result.problems, [], id);
  assert.ok(result.timeline, id);
  return result.timeline;
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "verification-timeline-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  // `parseTrace` reads schema/trace.schema.json at import time, so the built module needs the package's schema folder.
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  project = join(compiled, "project");
  cpSync(DIR, project, { recursive: true });
  timeline = (await import(pathToFileURL(join(compiled, "dist", "trace", "verification-timeline.js")).href)) as typeof TimelineModule;
  parse = (await import(pathToFileURL(join(compiled, "dist", "trace", "parse.js")).href)) as typeof ParseModule;
  replay = (await import(pathToFileURL(join(compiled, "dist", "trace", "replay.js")).href)) as typeof ReplayModule;
  const contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as {
    VERIFICATION_TIMELINE_VERSION: number;
  };
  version = contracts.VERIFICATION_TIMELINE_VERSION;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("the installed package builds the checked-in public JSONL and HTML bytes", () => {
  assert.equal(version, 1);
  const built = timelineOf("public");
  assert.equal(built.version, version);
  assert.equal(built.format, "mizzen-verification-timeline");
  assert.equal(built.withheld, 3);
  assert.deepEqual(built.gaps.map((gap) => [gap.sequence, gap.code]), [
    [5, "verification-timeline.missing-receipt"],
    [6, "verification-timeline.invalid-approval"],
  ]);
  assert.equal(timeline.verificationTimelineJsonl(built), readFileSync(join(project, "timeline.jsonl"), "utf8"));
  assert.equal(timeline.verificationTimelineHtml(built), readFileSync(join(project, "timeline.html"), "utf8"));
  assert.equal(parse.parseTrace(fixture<TraceDocument>("trace.json")).problems.length, 0);
});

test("the installed package replays the same order and keeps restricted values absent", () => {
  const built = timelineOf("public");
  const trace = parse.parseTrace(fixture<TraceDocument>("trace.json")).trace;
  assert.ok(trace);
  assert.deepEqual(built.entries.map((entry) => entry.sequence), trace.events.map((event) => event.sequence));
  const replayed = replay.replayTrace(trace);
  assert.equal(replayed.ok, true);
  assert.equal(replayed.events, built.entries.length);

  const text = `${timeline.verificationTimelineJsonl(built)}${timeline.verificationTimelineHtml(built)}`;
  for (const secret of ["checks/staff-links.txt", "docs/internal/release.md", "publish/staff.json", "/Users/"]) {
    assert.equal(text.includes(secret), false, `${secret} is absent from the public timeline`);
  }
  const staff = timelineOf("staff");
  assert.equal(staff.entries[4]?.result, "checks/staff-links.txt");
  assert.equal(timeline.verificationTimelineJsonl(staff).includes("publish/staff.json"), false);
});

test("the installed package reports a clean run as complete and refuses the unsafe trace", () => {
  assert.equal(timelineOf("clean").complete, true);
  assert.deepEqual(timelineOf("clean").gaps, []);

  const result = timeline.buildVerificationTimeline({
    version: 1,
    trace: fixture<TraceDocument>("unsafe-trace.json"),
  });
  assert.equal(result.timeline, undefined);
  assert.deepEqual(result.problems.map((problem) => problem.code), ["verification-timeline.trace"]);
  assert.equal(result.problems[0]?.message.includes("/Users/armin"), false);
});

test("the installed package gives the same bytes for the same input twice", () => {
  assert.equal(timeline.verificationTimelineJsonl(timelineOf("public")), timeline.verificationTimelineJsonl(timelineOf("public")));
  assert.equal(timeline.verificationTimelineHtml(timelineOf("public")), timeline.verificationTimelineHtml(timelineOf("public")));
});
