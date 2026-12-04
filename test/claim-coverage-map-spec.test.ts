/**
 * The Claim Coverage Map contract, checked against the fixtures the implementation and the installed case read. The
 * mixed case names one verified citation, one citation for another snapshot, and one uncited claim, so only the first
 * can raise coverage. The failure cases pin the positioned diagnostics.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ClaimCoverageCounts, ClaimCoverageInput, ClaimCoverageStatus } from "../src/contracts/claim-coverage.ts";
import type { EvidenceState } from "../src/contracts/evidence.ts";
import { CLAIM_COVERAGE_VERSION } from "../src/contracts/version.ts";
import { readEvidenceVocabulary } from "../src/evidence/vocabulary.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/claim-coverage-map/", import.meta.url));

interface ExpectedClaim {
  readonly id: string;
  readonly status: ClaimCoverageStatus;
  readonly citations: readonly string[];
}

interface Case {
  readonly id: string;
  readonly input: string;
  readonly report: boolean;
  readonly counts?: ClaimCoverageCounts;
  readonly claims?: readonly ExpectedClaim[];
  readonly withheld?: number;
  readonly codes: readonly string[];
  readonly paths: readonly string[];
  readonly pos?: ClaimCoverageInput["claims"][number]["span"];
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly Case[];
};

/** Reads one checked-in input. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** The evidence state of every id the public claims cite. */
function statesOf(input: ClaimCoverageInput): ReadonlyMap<string, EvidenceState> {
  const publicIds = new Set(input.public);
  const cited = input.claims.filter((claim) => publicIds.has(claim.id)).flatMap((claim) => claim.citations ?? []);
  const report = readEvidenceVocabulary({
    snapshot: input.snapshot,
    asOf: input.asOf,
    maxAgeDays: input.maxAgeDays,
    required: cited,
    entries: input.evidence,
  });
  return new Map(report.records.map((record) => [record.id, record.status]));
}

test("the fixture is versioned and every input names a snapshot and a fixed day", () => {
  assert.equal(EXPECTED.version, CLAIM_COVERAGE_VERSION);
  assert.equal(CLAIM_COVERAGE_VERSION, 1);
  assert.ok(EXPECTED.cases.length >= 3);
  for (const entry of EXPECTED.cases) {
    const input = fixture<ClaimCoverageInput>(entry.input);
    assert.equal(input.version, 1, entry.id);
    assert.notEqual(input.snapshot.trim(), "", entry.id);
    assert.match(input.asOf, /^\d{4}-\d{2}-\d{2}$/u, entry.id);
    assert.ok(Number.isInteger(input.maxAgeDays) && input.maxAgeDays >= 0, entry.id);
  }
});

test("the mixed case covers one claim only through its verified citation", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "mixed");
  assert.ok(entry?.counts !== undefined && entry.claims !== undefined && entry.withheld !== undefined);
  const input = fixture<ClaimCoverageInput>(entry.input);
  const states = statesOf(input);
  const publicClaims = input.claims.filter((claim) => input.public.includes(claim.id));

  assert.deepEqual(entry.counts, { claims: 3, covered: 1, unknown: 2, uncited: 1, broken: 1, percent: 33.33 });
  assert.equal(entry.withheld, input.claims.length - publicClaims.length);
  assert.deepEqual(entry.claims.map((claim) => claim.id), [...entry.claims.map((claim) => claim.id)].sort());

  for (const expected of entry.claims) {
    const claim = publicClaims.find((candidate) => candidate.id === expected.id);
    assert.ok(claim !== undefined, expected.id);
    const cited = [...new Set(claim.citations ?? [])].sort();
    assert.deepEqual(expected.citations, cited, `${expected.id} citations`);
    const covered = cited.some((id) => states.get(id) === "verified");
    assert.equal(expected.status, covered ? "covered" : "unknown", `${expected.id} status follows its citations`);
  }
  assert.equal(entry.counts.covered, entry.claims.filter((claim) => claim.status === "covered").length);
  assert.equal(input.public.length, entry.counts.claims);
  assert.ok(input.public.every((id) => !input.claims.some((claim) => claim.id === id && claim.statement.includes("internal"))));
});

test("every failure case names a stable code, a JSON Pointer, and a position when it has one", () => {
  for (const entry of EXPECTED.cases) {
    if (entry.report) continue;
    assert.ok(entry.codes.length > 0, `${entry.id} names why it failed`);
    assert.equal(entry.codes.length, entry.paths.length, `${entry.id} points at each code`);
    for (const code of entry.codes) assert.match(code, /^claim-coverage\./u, `${entry.id} code`);
    const input = fixture<ClaimCoverageInput>(entry.input);
    if (entry.pos !== undefined) {
      const second = input.claims[1];
      assert.ok(second !== undefined);
      assert.deepEqual(second.span, entry.pos, `${entry.id} positions the second span`);
    }
  }
});

test("the duplicate and unknown-public cases are the only failure inputs", () => {
  const duplicate = EXPECTED.cases.find((candidate) => candidate.id === "duplicate-claim");
  assert.deepEqual(duplicate?.codes, ["claim-coverage.duplicate-claim"]);
  assert.deepEqual(duplicate?.paths, ["/claims/1/id"]);
  const unknown = EXPECTED.cases.find((candidate) => candidate.id === "unknown-public");
  assert.deepEqual(unknown?.codes, ["claim-coverage.unknown-public"]);
  assert.deepEqual(unknown?.paths, ["/public/1"]);
});
