// acc-030-stability-contract contract: the version-0 fixture migrates to the checked-in version-1 order, the compatible
// candidate reports exactly the expected deprecation and addition, and the breaking, announced, and early candidates
// each stand on the side of the declared policy the contract names.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/stability-contract/", import.meta.url));

interface Entry {
  readonly surface: string;
  readonly id: string;
  readonly state: string;
  readonly replacement?: string;
  readonly removeIn?: string;
}

interface VersionZero {
  readonly version: number;
  readonly package: string;
  readonly surface: readonly string[];
}

interface Snapshot {
  readonly version: number;
  readonly package: string;
  readonly entries: readonly Entry[];
}

interface Report {
  readonly version: number;
  readonly baseline: string;
  readonly candidate: string;
  readonly passed: boolean;
  readonly changes: readonly {
    readonly surface: string;
    readonly id: string;
    readonly change: string;
    readonly breaking: boolean;
    readonly announced: boolean;
    readonly path: string;
    readonly replacement?: string;
  }[];
  readonly problems: readonly { readonly path: string; readonly code: string }[];
}

/** Reads one checked-in fixture. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** The identity the contract compares entries by. */
function key(entry: Entry): string {
  return `${entry.surface}:${entry.id}`;
}

/** Sorts changes the way the report does. */
function order(a: { surface: string; id: string; change: string }, b: { surface: string; id: string; change: string }): number {
  for (const [left, right] of [[a.surface, b.surface], [a.id, b.id], [a.change, b.change]] as const) {
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

/** The changes the two snapshots declare, computed without the implementation. */
function changes(baseline: Snapshot, candidate: Snapshot): Report["changes"] {
  const now = new Map(candidate.entries.map((entry) => [key(entry), entry]));
  const before = new Map(baseline.entries.map((entry) => [key(entry), entry]));
  const report: Report["changes"][number][] = [];
  baseline.entries.forEach((entry, index) => {
    const next = now.get(key(entry));
    if (next === undefined) {
      report.push({
        surface: entry.surface,
        id: entry.id,
        change: "removed",
        breaking: true,
        announced: entry.state === "deprecated" && entry.replacement !== undefined && entry.removeIn !== undefined,
        path: `/entries/${index}`,
        ...(entry.replacement === undefined ? {} : { replacement: entry.replacement }),
      });
    } else if (entry.state === "active" && next.state === "deprecated") {
      report.push({ surface: entry.surface, id: entry.id, change: "deprecated", breaking: false, announced: true, path: `/entries/${index}` });
    }
  });
  candidate.entries.forEach((entry, index) => {
    if (!before.has(key(entry))) {
      report.push({ surface: entry.surface, id: entry.id, change: "added", breaking: false, announced: true, path: `/entries/${index}` });
    }
  });
  return report.sort(order);
}

test("#1619 the version-0 fixture migrates to the checked-in version-1 order and state", () => {
  const previous = fixture<VersionZero>("previous-0.2.8.json");
  const migrated = fixture<Snapshot>("migrated-0.2.8.json");
  assert.equal(previous.version, 0);
  assert.equal(migrated.version, 1);
  assert.equal(migrated.package, previous.package);
  assert.deepEqual(
    migrated.entries,
    previous.surface.map((item) => {
      const colon = item.indexOf(":");
      return { surface: item.slice(0, colon), id: item.slice(colon + 1), state: "active" };
    }),
  );
  assert.deepEqual(
    [...new Set(migrated.entries.map((entry) => entry.surface))],
    ["cli", "schema", "sdk"],
  );
});

test("#1619 the compatible candidate reports exactly the checked-in deprecation and addition", () => {
  const baseline = fixture<Snapshot>("migrated-0.2.8.json");
  const candidate = fixture<Snapshot>("candidate-0.3.0.json");
  const expected = fixture<Report>("expected-compatible.json");
  assert.equal(expected.version, 1);
  assert.equal(expected.baseline, baseline.package);
  assert.equal(expected.candidate, candidate.package);
  assert.equal(expected.passed, true);
  assert.deepEqual(expected.problems, []);
  assert.deepEqual(expected.changes, changes(baseline, candidate));
  assert.deepEqual(expected.changes.map((change) => [change.surface, change.id, change.change]), [
    ["sdk", "legacyReadKnowledge", "deprecated"],
    ["sdk", "verifyKnowledgeSnapshot", "added"],
  ]);
  const legacy = candidate.entries.find((entry) => key(entry) === "sdk:legacyReadKnowledge");
  assert.deepEqual([legacy?.state, legacy?.replacement, legacy?.removeIn], ["deprecated", "readKnowledgeSnapshot", "0.4.0"]);
});

test("#1619 the breaking candidate removes an active entry the baseline never deprecated", () => {
  const baseline = fixture<Snapshot>("migrated-0.2.8.json");
  const candidate = fixture<Snapshot>("candidate-breaking.json");
  const removed = baseline.entries.filter((entry) => !candidate.entries.some((next) => key(next) === key(entry)));
  assert.deepEqual(removed.map(key), ["cli:doctor"]);
  assert.equal(removed[0]?.state, "active");
  assert.equal(candidate.entries.some((entry) => key(entry) === "cli:doctor"), false);
});

test("#1619 the announced removal reaches removeIn while the early removal does not", () => {
  const baseline = fixture<Snapshot>("baseline-deprecated.json");
  const announced = fixture<Snapshot>("candidate-announced.json");
  const early = fixture<Snapshot>("candidate-early.json");
  const legacy = baseline.entries.find((entry) => key(entry) === "sdk:legacyReadKnowledge");
  assert.equal(legacy?.state, "deprecated");
  assert.equal(legacy?.removeIn, "0.3.0");
  assert.equal(announced.package >= "0.3.0", true);
  assert.equal(early.package < "0.3.0", true);
  assert.equal(announced.entries.some((entry) => key(entry) === "sdk:legacyReadKnowledge"), false);
  assert.equal(early.entries.some((entry) => key(entry) === "sdk:legacyReadKnowledge"), false);
  assert.deepEqual(changes(baseline, announced), [
    { surface: "sdk", id: "legacyReadKnowledge", change: "removed", breaking: true, announced: true, path: "/entries/0", replacement: "readKnowledgeSnapshot" },
  ]);
});
