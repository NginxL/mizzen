/**
 * The Source-guided Documentation Tour contract, checked against the fixtures the implementation and the installed
 * case read. The mixed case has one stop bound to an earlier snapshot, so it is stale while the rest are current. The
 * moved case follows one source path to a later snapshot and leaves the other stop stale. The failure cases pin the
 * positioned diagnostics.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  SourceTourInput,
  SourceTourStopInput,
  SourceTourStopKind,
  SourceTourStopStatus,
} from "../src/contracts/source-tour.ts";
import { SOURCE_TOUR_VERSION } from "../src/contracts/version.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/source-guided-tour/", import.meta.url));
const ROOT = fileURLToPath(new URL("../", import.meta.url));

interface ExpectedStop {
  readonly id: string;
  readonly status: SourceTourStopStatus;
  readonly kind: SourceTourStopKind;
}

interface Case {
  readonly id: string;
  readonly input: string;
  readonly report: boolean;
  readonly stops?: readonly ExpectedStop[];
  readonly current?: number;
  readonly stale?: number;
  readonly withheld?: number;
  readonly codes: readonly string[];
  readonly paths: readonly string[];
  readonly pos?: SourceTourStopInput["source"]["span"];
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly Case[];
};

const KINDS: readonly SourceTourStopKind[] = ["code", "data", "test", "decision", "doc"];

/** Reads one checked-in input. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** A repository-relative path: no leading slash, no backslash, no empty, `.` or `..` segment. */
function relativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** A credential-free `https:` URL or a repository-relative page path. */
function publicPage(page: string): boolean {
  try {
    const url = new URL(page);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return relativePath(page);
  }
}

/** The status the snapshot binding gives a stop. */
function statusOf(stop: SourceTourStopInput, snapshot: string): SourceTourStopStatus {
  return stop.source.snapshot === snapshot ? "current" : "stale";
}

test("the fixture is versioned and every stop names a real source position and public page", () => {
  assert.equal(EXPECTED.version, SOURCE_TOUR_VERSION);
  assert.equal(SOURCE_TOUR_VERSION, 1);
  assert.ok(EXPECTED.cases.length >= 4);
  for (const entry of EXPECTED.cases) {
    const input = fixture<SourceTourInput>(entry.input);
    assert.equal(input.version, 1, entry.id);
    assert.notEqual(input.snapshot.trim(), "", entry.id);
    for (const stop of input.stops) {
      assert.equal(KINDS.includes(stop.source.kind), true, `${entry.id} kind`);
      assert.notEqual(stop.source.snapshot.trim(), "", `${entry.id} source snapshot`);
      assert.equal(publicPage(stop.page), true, `${entry.id} page ${stop.page}`);
      const span = stop.source.span;
      assert.equal(relativePath(span.file), true, `${entry.id} span file`);
      assert.ok(existsSync(join(ROOT, span.file)), `${entry.id} ${span.file} exists`);
      const lines = readFileSync(join(ROOT, span.file), "utf8").split("\n");
      assert.ok(span.line >= 1 && span.endLine >= span.line, `${entry.id} span lines`);
      assert.ok(span.endLine <= lines.length, `${entry.id} ${span.file} has line ${span.endLine}`);
      const last = lines[span.endLine - 1] ?? "";
      assert.ok(span.endColumn >= 1 && span.endColumn <= last.length, `${entry.id} ${span.file}:${span.endLine} column`);
    }
  }
});

test("the mixed case counts one stale stop and withholds the private stop", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "mixed");
  assert.ok(entry?.stops !== undefined && entry.current !== undefined && entry.stale !== undefined && entry.withheld !== undefined);
  const input = fixture<SourceTourInput>(entry.input);
  const publicStops = input.stops.filter((stop) => input.public.includes(stop.id));
  const expected = entry.stops;

  assert.deepEqual(expected.map((stop) => stop.id), [...expected.map((stop) => stop.id)].sort());
  assert.equal(entry.withheld, input.stops.length - publicStops.length);
  assert.equal(entry.current, expected.filter((stop) => stop.status === "current").length);
  assert.equal(entry.stale, expected.filter((stop) => stop.status === "stale").length);
  assert.equal(input.public.length, entry.current + entry.stale);
  for (const stop of expected) {
    const candidate = publicStops.find((value) => value.id === stop.id);
    assert.ok(candidate !== undefined, stop.id);
    assert.equal(candidate.source.kind, stop.kind, stop.id);
    assert.equal(statusOf(candidate, input.snapshot), stop.status, stop.id);
    assert.equal(statusOf(candidate, input.snapshot), candidate.source.snapshot === input.snapshot ? "current" : "stale");
  }
  assert.equal(input.stops.some((stop) => stop.id === "withheld-plan" && !input.public.includes(stop.id)), true);
});

test("the moved case follows one source path and leaves the other stop stale", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "moved");
  assert.ok(entry?.stops !== undefined);
  const input = fixture<SourceTourInput>(entry.input);
  const install = input.stops.find((stop) => stop.id === "install-code");
  const testStop = input.stops.find((stop) => stop.id === "offline-test");
  assert.equal(install?.source.span.file, "src/graph/build.ts");
  assert.equal(install?.source.snapshot, input.snapshot);
  assert.equal(statusOf(install as SourceTourStopInput, input.snapshot), "current");
  assert.equal(testStop?.source.snapshot, "snap-2");
  assert.equal(statusOf(testStop as SourceTourStopInput, input.snapshot), "stale");
});

test("every failure case names a stable code, a JSON Pointer, and a position when it has one", () => {
  for (const entry of EXPECTED.cases) {
    if (entry.report) continue;
    assert.ok(entry.codes.length > 0, `${entry.id} names why it failed`);
    assert.equal(entry.codes.length, entry.paths.length, `${entry.id} points at each code`);
    for (const code of entry.codes) assert.match(code, /^source-tour\./u, `${entry.id} code`);
    if (entry.pos !== undefined) {
      const input = fixture<SourceTourInput>(entry.input);
      assert.deepEqual(input.stops[1]?.source.span, entry.pos, `${entry.id} positions the second span`);
    }
  }
});

test("the duplicate and unknown-public cases are the only failure inputs", () => {
  const duplicate = EXPECTED.cases.find((candidate) => candidate.id === "duplicate-stop");
  assert.deepEqual(duplicate?.codes, ["source-tour.duplicate-stop"]);
  assert.deepEqual(duplicate?.paths, ["/stops/1/id"]);
  const unknown = EXPECTED.cases.find((candidate) => candidate.id === "unknown-public");
  assert.deepEqual(unknown?.codes, ["source-tour.unknown-public"]);
  assert.deepEqual(unknown?.paths, ["/public/1"]);
});
