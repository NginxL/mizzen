/**
 * The Unknown Evidence Map builder (#1639): an entry resolves only through verified evidence, a skipped, failed,
 * stale, or missing record keeps it open, public filtering keeps a private unknown out of both renderings, the two
 * fixture snapshots reconcile deterministically, and every shape fault is positioned.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  UnknownEvidenceComparison,
  UnknownEvidenceInput,
  UnknownEvidenceReport,
} from "../src/contracts/unknown-evidence.ts";
import { UNKNOWN_EVIDENCE_MAP_VERSION } from "../src/contracts/version.ts";
import {
  createUnknownEvidenceMap,
  reconcileUnknownEvidenceMaps,
  unknownEvidenceHtml,
  unknownEvidenceJson,
} from "../src/evidence/unknown-map.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/unknown-evidence-map/", import.meta.url));

interface MutableSource {
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

interface MutableEvidence {
  id: string;
  source: { kind: string; origin: string };
  snapshot: string;
  executedAt?: string;
  observation?: { outcome?: string; metric?: string; unit?: string; value?: number };
}

interface MutableUnknown {
  id: string;
  source: MutableSource;
  scope: { kind: string; value: string }[];
  reason: { code: string; message: string };
  neededEvidence: string;
}

interface MutableInput {
  version: number;
  snapshot: string;
  asOf: string;
  maxAgeDays: number;
  public: string[];
  unknowns: MutableUnknown[];
  evidence: MutableEvidence[];
}

/** Reads one checked-in fixture as decoded JSON. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** A fresh copy of one fixture input. */
function input(name: "baseline-input.json" | "current-input.json" = "baseline-input.json"): MutableInput {
  return fixture<MutableInput>(name);
}

/** Builds from a value a test may have shaped into an invalid case. */
function build(value: unknown): ReturnType<typeof createUnknownEvidenceMap> {
  return createUnknownEvidenceMap(value as UnknownEvidenceInput);
}

/** The problem codes one input gives. */
function codesOf(value: unknown): readonly string[] {
  return build(value).problems.map((problem) => problem.code);
}

/** The report of an input, required to exist. */
function report(value: unknown = input()): UnknownEvidenceReport {
  const result = build(value);
  assert.deepEqual(result.problems, []);
  assert.ok(result.report !== undefined);
  return result.report;
}

/** The comparison of the two checked-in snapshots. */
function comparison(): UnknownEvidenceComparison {
  return reconcileUnknownEvidenceMaps(report(input("baseline-input.json")), report(input("current-input.json")));
}

test("the baseline keeps every public unknown open and withholds one", () => {
  const built = report(input("baseline-input.json"));
  assert.equal(built.version, UNKNOWN_EVIDENCE_MAP_VERSION);
  assert.equal(built.format, "mizzen-unknown-evidence-map");
  assert.equal(built.snapshot, "snap-1");
  assert.deepEqual(built.counts, { unknowns: 5, open: 5, resolved: 0, withheld: 1 });
  assert.deepEqual(built.unknowns.map((unknown) => [unknown.id, unknown.status, unknown.evidence.state]), [
    ["changed-gap", "open", "missing"],
    ["install-offline", "open", "unknown"],
    ["removed-gap", "open", "missing"],
    ["telemetry-default", "open", "stale"],
    ["windows-supported", "open", "missing"],
  ]);
  assert.deepEqual(built.unknowns[1]?.scope, [
    { kind: "platform", value: "linux" },
    { kind: "version", value: "v2" },
  ], "scope is sorted by kind then value");
});

test("the current snapshot resolves only the two verified records and keeps failed and missing ones open", () => {
  const built = report(input("current-input.json"));
  assert.equal(built.snapshot, "snap-2");
  assert.deepEqual(built.counts, { unknowns: 5, open: 3, resolved: 2, withheld: 1 });
  assert.deepEqual(built.unknowns.map((unknown) => [unknown.id, unknown.status, unknown.evidence.state]), [
    ["added-gap", "open", "missing"],
    ["changed-gap", "resolved", "verified"],
    ["install-offline", "resolved", "verified"],
    ["telemetry-default", "open", "missing"],
    ["windows-supported", "open", "invalid"],
  ]);
  assert.deepEqual(built.unknowns[2]?.evidence, {
    id: "evidence-install",
    state: "verified",
    resolved: true,
    reason: "The evidence is fresh and settles the claim for the snapshot.",
    source: "https://ci.example.org/runs/11",
    snapshot: "snap-2",
  });
});

test("the checked-in JSON and HTML are the public bytes", () => {
  const built = report(input("current-input.json"));
  assert.equal(unknownEvidenceJson(built), readFileSync(join(DIR, "current-report.json"), "utf8"));
  assert.equal(unknownEvidenceHtml(built), readFileSync(join(DIR, "current-report.html"), "utf8"));
  const html = unknownEvidenceHtml(built);
  assert.match(html, /^<!doctype html>\n/u);
  assert.ok(html.endsWith("</html>\n"));
  assert.doesNotMatch(html, /<script|\ssrc=|<link|stylesheet/iu);
});

test("the baseline report bytes and the reconciliation are checked in", () => {
  assert.equal(unknownEvidenceJson(report(input("baseline-input.json"))), readFileSync(join(DIR, "baseline-report.json"), "utf8"));
  assert.deepEqual(comparison(), fixture<UnknownEvidenceComparison>("reconciliation.json"));
});

test("reconciliation names added, removed, changed, resolved, and stable entries", () => {
  assert.deepEqual(comparison(), {
    version: 1,
    baseline: "snap-1",
    current: "snap-2",
    changes: [
      { id: "added-gap", change: "added", to: "open" },
      { id: "changed-gap", change: "changed", from: "open", to: "resolved" },
      { id: "install-offline", change: "resolved", from: "open", to: "resolved" },
      { id: "removed-gap", change: "removed", from: "open" },
    ],
    stable: [
      report(input("current-input.json")).unknowns.find((unknown) => unknown.id === "telemetry-default")!,
      report(input("current-input.json")).unknowns.find((unknown) => unknown.id === "windows-supported")!,
    ],
  });
});

test("a stable entry reopens when verified evidence disappears and stays stable while resolved", () => {
  const baseline = input();
  baseline.public = ["install-offline"];
  const closed = baseline.unknowns.find((unknown) => unknown.id === "install-offline")!;
  closed.neededEvidence = "evidence-install";
  baseline.evidence = [{
    id: "evidence-install",
    source: { kind: "test", origin: "https://ci.example.org/runs/7" },
    snapshot: "snap-1",
    executedAt: "2026-05-01T09:00:00Z",
    observation: { outcome: "passed" },
  }];
  const reopened = input();
  reopened.snapshot = "snap-3";
  reopened.public = ["install-offline"];
  reopened.unknowns = [reopened.unknowns.find((unknown) => unknown.id === "install-offline")!];
  reopened.evidence = [{
    id: "evidence-install",
    source: { kind: "test", origin: "https://ci.example.org/runs/7" },
    snapshot: "snap-3",
    executedAt: "2026-05-01T09:00:00Z",
    observation: { outcome: "failed" },
  }];
  const earlier = report(baseline);
  const later = report(reopened);
  assert.equal(earlier.unknowns.find((unknown) => unknown.id === "install-offline")?.status, "resolved");
  assert.equal(later.unknowns[0]?.status, "open");
  const changed = reconcileUnknownEvidenceMaps(earlier, later);
  assert.deepEqual(changed.changes, [{ id: "install-offline", change: "reopened", from: "resolved", to: "open" }]);
  assert.deepEqual(changed.stable, []);

  reopened.snapshot = "snap-4";
  reopened.evidence[0]!.snapshot = "snap-4";
  reopened.evidence[0]!.observation = { outcome: "passed" };
  const stable = reconcileUnknownEvidenceMaps(earlier, report(reopened));
  assert.deepEqual(stable.changes, []);
  assert.deepEqual(stable.stable.map((unknown) => [unknown.id, unknown.status]), [["install-offline", "resolved"]]);
});

test("a withheld unknown leaves no id, source, scope, reason, or evidence behind", () => {
  const built = report(input());
  const json = unknownEvidenceJson(built);
  const html = unknownEvidenceHtml(built);
  for (const secret of ["internal-rollout", "internal/rollout.md", "internal.example.org", "The internal rollout date stays private.", "evidence-internal"]) {
    assert.equal(json.includes(secret), false, `${secret} never reaches the JSON`);
    assert.equal(html.includes(secret), false, `${secret} never reaches the HTML`);
  }
});

test("reversing every input list gives the same report and bytes", () => {
  const forward = report(input("current-input.json"));
  const reversed = input("current-input.json");
  reversed.public.reverse();
  reversed.unknowns.reverse();
  reversed.unknowns.forEach((unknown) => unknown.scope.reverse());
  reversed.evidence.reverse();
  const backward = report(reversed);
  assert.deepEqual(backward, forward);
  assert.equal(unknownEvidenceJson(backward), unknownEvidenceJson(forward));
  assert.equal(unknownEvidenceHtml(backward), unknownEvidenceHtml(forward));
  assert.deepEqual(reconcileUnknownEvidenceMaps(report(input()), report(reversed)), comparison());
});

test("no public unknown gives zero counts and a page that says so", () => {
  const value = input();
  value.public = [];
  const built = report(value);
  assert.deepEqual(built.counts, { unknowns: 0, open: 0, resolved: 0, withheld: 6 });
  assert.deepEqual(built.unknowns, []);
  assert.ok(unknownEvidenceHtml(built).includes("No public unknown is declared."));
});

test("HTML escapes text, prints an empty scope as everywhere, and omits a non-https evidence source", () => {
  const value = input();
  value.public = ["install-offline"];
  value.unknowns[0]!.scope = [];
  value.unknowns[0]!.reason.message = 'Offline <script>alert("x")</script> install.';
  value.evidence = [{
    id: "evidence-install",
    source: { kind: "test", origin: "file:///Users/example/private" },
    snapshot: "snap-1",
    executedAt: "2026-05-01T09:00:00Z",
    observation: { outcome: "passed" },
  }];
  const built = report(value);
  const html = unknownEvidenceHtml(built);
  assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
  assert.equal(html.includes("<script>"), false);
  assert.ok(html.includes("Scope: everywhere"));
  assert.equal(built.unknowns[0]?.evidence.source, undefined);
  assert.equal(unknownEvidenceJson(built).includes("file:"), false);
  assert.equal(html.includes("file:"), false);
});

test("every shape fault is refused without a report", () => {
  const cases: readonly {
    readonly name: string;
    readonly value: () => unknown;
    readonly code: string;
    readonly path: string;
  }[] = [
    { name: "not an object", value: () => null, code: "unknown-evidence.version", path: "" },
    { name: "wrong version", value: () => ({ ...input(), version: 2 }), code: "unknown-evidence.version", path: "" },
    { name: "unknown key", value: () => ({ ...input(), extra: 1 }), code: "unknown-evidence.unknown-key", path: "/extra" },
    { name: "empty snapshot", value: () => ({ ...input(), snapshot: " " }), code: "unknown-evidence.snapshot", path: "/snapshot" },
    { name: "bad as-of", value: () => ({ ...input(), asOf: "2026-13-01" }), code: "unknown-evidence.as-of", path: "/asOf" },
    { name: "bad max age", value: () => ({ ...input(), maxAgeDays: -1 }), code: "unknown-evidence.max-age", path: "/maxAgeDays" },
    { name: "public is not a list", value: () => ({ ...input(), public: "install-offline" }), code: "unknown-evidence.type", path: "/public" },
    { name: "unknowns is not a list", value: () => ({ ...input(), unknowns: {} }), code: "unknown-evidence.type", path: "/unknowns" },
    { name: "evidence is not a list", value: () => ({ ...input(), evidence: {} }), code: "unknown-evidence.type", path: "/evidence" },
    {
      name: "unknown is not an object",
      value: () => {
        const value = input();
        value.unknowns[0] = null as unknown as MutableUnknown;
        return value;
      },
      code: "unknown-evidence.unknown",
      path: "/unknowns/0",
    },
    {
      name: "empty unknown id",
      value: () => {
        const value = input();
        value.unknowns[0]!.id = "";
        return value;
      },
      code: "unknown-evidence.unknown",
      path: "/unknowns/0/id",
    },
    {
      name: "absolute source",
      value: () => {
        const value = input();
        value.unknowns[0]!.source.file = "/Users/example/secret.md";
        return value;
      },
      code: "unknown-evidence.source",
      path: "/unknowns/0/source",
    },
    {
      name: "source ends before it starts",
      value: () => {
        const value = input();
        value.unknowns[0]!.source.endLine = 3;
        return value;
      },
      code: "unknown-evidence.source",
      path: "/unknowns/0/source",
    },
    {
      name: "bad scope kind",
      value: () => {
        const value = input();
        value.unknowns[0]!.scope = [{ kind: "moment", value: "today" }];
        return value;
      },
      code: "unknown-evidence.scope",
      path: "/unknowns/0/scope",
    },
    {
      name: "empty scope value",
      value: () => {
        const value = input();
        value.unknowns[0]!.scope = [{ kind: "platform", value: " " }];
        return value;
      },
      code: "unknown-evidence.scope",
      path: "/unknowns/0/scope",
    },
    {
      name: "unknown reason code",
      value: () => {
        const value = input();
        value.unknowns[0]!.reason.code = "maybe";
        return value;
      },
      code: "unknown-evidence.reason",
      path: "/unknowns/0/reason",
    },
    {
      name: "empty reason message",
      value: () => {
        const value = input();
        value.unknowns[0]!.reason.message = " ";
        return value;
      },
      code: "unknown-evidence.reason",
      path: "/unknowns/0/reason",
    },
    {
      name: "empty needed evidence",
      value: () => {
        const value = input();
        value.unknowns[0]!.neededEvidence = "";
        return value;
      },
      code: "unknown-evidence.needed-evidence",
      path: "/unknowns/0/neededEvidence",
    },
    {
      name: "duplicate unknown",
      value: () => {
        const value = input();
        value.unknowns[1]!.id = value.unknowns[0]!.id;
        return value;
      },
      code: "unknown-evidence.duplicate-unknown",
      path: "/unknowns/1/id",
    },
    {
      name: "duplicate public",
      value: () => {
        const value = input();
        value.public.push("install-offline");
        return value;
      },
      code: "unknown-evidence.duplicate-public",
      path: "/public/5",
    },
    {
      name: "unknown public",
      value: () => {
        const value = input();
        value.public.push("missing-unknown");
        return value;
      },
      code: "unknown-evidence.unknown-public",
      path: "/public/5",
    },
    {
      name: "bad evidence entry",
      value: () => {
        const value = input();
        value.evidence[0] = { id: "evidence-install" } as MutableEvidence;
        return value;
      },
      code: "unknown-evidence.evidence",
      path: "/evidence/0",
    },
  ];
  for (const entry of cases) {
    const result = build(entry.value());
    assert.equal(result.report, undefined, `${entry.name} has no report`);
    assert.deepEqual(result.problems.map((problem) => problem.code), [entry.code], `${entry.name} code`);
    assert.deepEqual(result.problems.map((problem) => problem.path), [entry.path], `${entry.name} path`);
  }
});

test("the duplicate fixture reports its second source and the unknown-public fixture names its public index", () => {
  const duplicate = build(fixture("duplicate-unknown-input.json"));
  assert.equal(duplicate.report, undefined);
  assert.deepEqual(duplicate.problems.map((problem) => problem.code), ["unknown-evidence.duplicate-unknown"]);
  assert.deepEqual(duplicate.problems[0]?.pos, { file: "docs/install.md", line: 9, column: 1, endLine: 9, endColumn: 32 });
  const unknown = build(fixture("unknown-public-input.json"));
  assert.equal(unknown.report, undefined);
  assert.deepEqual(unknown.problems.map((problem) => [problem.code, problem.path]), [
    ["unknown-evidence.unknown-public", "/public/1"],
  ]);
});
