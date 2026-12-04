/**
 * The Multi-repository Trust Map contract, checked against the fixtures the implementation and the installed case read.
 * Two namespaced repositories share the local id `pricing` without colliding, one public repository hides a private
 * entry, and one whole repository is restricted. The expected statuses rest on the versioned evidence vocabulary, so a
 * stale record never verifies an entry, a failed check stays failed, and a declared unknown is never upgraded.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { OrganizationTrustMapInput, TrustMapEntryInput } from "../src/contracts/organization-trust-map.ts";
import type { EvidenceEntryInput, EvidenceState } from "../src/contracts/evidence.ts";
import type { SourcePos } from "../src/contracts/source.ts";
import { ORGANIZATION_TRUST_MAP_VERSION } from "../src/contracts/version.ts";
import { readEvidenceVocabulary } from "../src/evidence/vocabulary.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/organization-trust-map/", import.meta.url));

interface ExpectedEntry {
  readonly id: string;
  readonly status: "verified" | "unverified" | "failed" | "unknown";
  readonly knowledge: string;
  readonly evidence: readonly { readonly id: string; readonly state: EvidenceState }[];
  readonly unknown?: "open" | "resolved";
}

interface ExpectedCase {
  readonly id: string;
  readonly input: string;
  readonly variant?: "private" | "public";
  readonly report: boolean;
  readonly counts?: Record<string, number>;
  readonly entries?: readonly ExpectedEntry[];
  readonly hidden?: readonly string[];
  readonly codes?: readonly string[];
  readonly paths?: readonly string[];
  readonly pos?: SourcePos;
}

const EXPECTED: { readonly version: number; readonly cases: readonly ExpectedCase[] } =
  JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as { readonly version: number; readonly cases: readonly ExpectedCase[] };

/** Reads one checked-in input. */
function input(name: string): OrganizationTrustMapInput {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as OrganizationTrustMapInput;
}

/** One expected case by id. */
function caseOf(id: string): ExpectedCase {
  const found = EXPECTED.cases.find((entry) => entry.id === id);
  assert.ok(found, `expected case ${id}`);
  return found;
}

/** Every entry of both repositories with its qualified id. */
function qualified(entry: OrganizationTrustMapInput): { readonly id: string; readonly namespace: string; readonly entry: TrustMapEntryInput }[] {
  return entry.repositories.flatMap((repository) =>
    repository.entries.map((item) => ({ id: `${repository.namespace}/${item.id}`, namespace: repository.namespace, entry: item })));
}

/** The evidence records one repository's entries cite, read against its own snapshot. */
function recordsOf(entry: OrganizationTrustMapInput, namespace: string): ReadonlyMap<string, EvidenceState> {
  const repository = entry.repositories.find((item) => item.namespace === namespace)!;
  const cited = repository.entries.flatMap((item) => [...item.evidence, ...(item.unknown?.neededEvidence === undefined ? [] : [item.unknown.neededEvidence])]);
  const report = readEvidenceVocabulary({
    snapshot: repository.snapshot,
    asOf: entry.asOf,
    maxAgeDays: entry.maxAgeDays,
    required: [...new Set(cited)].sort(),
    entries: entry.evidence as readonly EvidenceEntryInput[],
  });
  assert.deepEqual(report.problems, []);
  return new Map(report.records.map((record) => [record.id, record.status]));
}

test("the fixture names version 1 and the two namespaced bundles", () => {
  assert.equal(EXPECTED.version, 1);
  assert.equal(ORGANIZATION_TRUST_MAP_VERSION, 1);
  const fixture = input("input.json");
  assert.equal(fixture.version, 1);
  assert.equal(fixture.repositories.length, 2);
  const namespaces = fixture.repositories.map((repository) => repository.namespace);
  assert.deepEqual(namespaces, ["beacon", "atlas"]);
  assert.equal(new Set(namespaces).size, 2);
  for (const repository of fixture.repositories) {
    assert.match(repository.namespace, /^[^/\s]+$/u);
    assert.equal(repository.entries.length, new Set(repository.entries.map((entry) => entry.id)).size);
  }
});

test("the two repositories may share a local id because every public identity is qualified", () => {
  const fixture = input("input.json");
  const shared = qualified(fixture).filter((entry) => entry.entry.id === "pricing");
  assert.deepEqual(shared.map((entry) => entry.id), ["beacon/pricing", "atlas/pricing"]);
  assert.equal(new Set(shared.map((entry) => entry.id)).size, 2);
  assert.deepEqual(caseOf("private-map").entries?.map((entry) => entry.id), [
    "atlas/api-errors",
    "atlas/billing",
    "atlas/docs-home",
    "atlas/pricing",
    "beacon/pricing",
    "beacon/security",
  ]);
});

test("every expected status rests on the cited evidence read for that repository's snapshot", () => {
  const fixture = input("input.json");
  const entries = new Map(qualified(fixture).map((entry) => [entry.id, entry]));
  for (const expected of caseOf("private-map").entries ?? []) {
    const found = entries.get(expected.id);
    assert.ok(found, `declared entry ${expected.id}`);
    const records = recordsOf(fixture, found.namespace);
    for (const citation of expected.evidence) {
      assert.equal(records.get(citation.id), citation.state, `${expected.id} cites ${citation.id} as ${citation.state}`);
    }
    const declared = found.entry.unknown;
    if (expected.unknown === undefined) {
      assert.equal(declared, undefined, `${expected.id} declares no unknown`);
      continue;
    }
    assert.ok(declared, `${expected.id} declares an unknown`);
    const needed = declared.neededEvidence === undefined ? "missing" : records.get(declared.neededEvidence) ?? "missing";
    assert.equal(expected.unknown, needed === "verified" ? "resolved" : "open", `${expected.id} unknown is ${expected.unknown}`);
  }
  const verified = caseOf("private-map").entries?.filter((entry) => entry.status === "verified") ?? [];
  for (const entry of verified) {
    assert.ok(entry.evidence.length > 0, `${entry.id} is verified by a cited record, never by absence`);
    assert.ok(entry.evidence.every((citation) => citation.state === "verified"), `${entry.id} cites only verified records`);
  }
});

test("the public case is the private case minus the withheld rows", () => {
  const privateCase = caseOf("private-map");
  const publicCase = caseOf("public-map");
  assert.equal(privateCase.variant, "private");
  assert.equal(publicCase.variant, "public");
  assert.equal(publicCase.counts?.withheldEntries, (privateCase.entries?.length ?? 0) - (publicCase.entries?.length ?? 0));
  assert.equal(publicCase.counts?.withheldRepositories, 1);
  const shown = new Set(publicCase.entries?.map((entry) => entry.id));
  for (const hidden of ["atlas/billing", "beacon/pricing", "beacon/security"]) assert.equal(shown.has(hidden), false);
});

test("every hidden string is present in the private input, so the public case proves it was filtered", () => {
  const fixture = input("input.json");
  const text = readFileSync(join(DIR, "input.json"), "utf8");
  const qualifiedIds = new Set(qualified(fixture).map((entry) => entry.id));
  for (const hidden of caseOf("public-map").hidden ?? []) {
    const present = qualifiedIds.has(hidden) || text.includes(hidden);
    assert.ok(present, `private input names ${hidden}`);
  }
});

test("the invalid case points at the values it refuses, in the contract's sorted order", () => {
  const invalid = input("invalid-input.json");
  const expected = caseOf("invalid-map");
  assert.equal(expected.report, false);
  assert.equal(new Set(expected.codes).size, expected.codes?.length);
  assert.equal(new Set(expected.paths).size, expected.paths?.length);
  assert.deepEqual([...(expected.paths ?? [])].sort(), expected.paths);
  assert.ok(expected.codes?.includes("organization-trust-map.restricted-public"));
  assert.equal(invalid.repositories[1]?.public, false);
  assert.ok(expected.pos);
  const first = invalid.repositories[0]?.entries[1];
  assert.deepEqual(first?.source, expected.pos);
});
