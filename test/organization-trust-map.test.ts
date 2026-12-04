/**
 * The Multi-repository Trust Map builder: two namespaced bundles combine without a collision, the public variant drops a
 * restricted repository and an unpublished entry before rendering any metadata, and trust is never upgraded by missing
 * evidence. Every diagnostic, the canonical JSON, the HTML page, and deterministic ordering are exercised.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { OrganizationTrustMapInput, TrustMapEntry, TrustMapRepositoryInput } from "../src/contracts/organization-trust-map.ts";
import { canonicalJson } from "../src/data/canonical.ts";
import {
  createOrganizationTrustMap,
  organizationTrustMapHtml,
  organizationTrustMapJson,
} from "../src/federation/trust-map.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/organization-trust-map/", import.meta.url));

/** Reads one checked-in input. */
function input(name = "input.json"): OrganizationTrustMapInput {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as OrganizationTrustMapInput;
}

/** Reads one checked-in expected file. */
function copied(name: string): string {
  return readFileSync(join(DIR, name), "utf8");
}

/** The diagnostic codes a mutated input produces. */
function codesOf(value: unknown): readonly string[] {
  return createOrganizationTrustMap(value).problems.map((problem) => problem.code);
}

/** The diagnostic paths a mutated input produces. */
function pathsOf(value: unknown): readonly string[] {
  return createOrganizationTrustMap(value).problems.map((problem) => problem.path);
}

/** The entries of one variant, flattened. */
function entriesOf(value: OrganizationTrustMapInput): readonly TrustMapEntry[] {
  return createOrganizationTrustMap(value).map!.repositories.flatMap((repository) => repository.entries);
}

/** The first entry with one qualified id. */
function entryOf(value: OrganizationTrustMapInput, id: string): TrustMapEntry {
  const found = entriesOf(value).filter((entry) => entry.id === id);
  assert.equal(found.length, 1, `one entry ${id}`);
  return found[0]!;
}

/** Replaces one entry while leaving the rest of the fixture intact. */
function withEntry(value: OrganizationTrustMapInput, repository: number, entry: number, change: (entry: Record<string, unknown>) => Record<string, unknown>): OrganizationTrustMapInput {
  const copy = structuredClone(value) as unknown as { repositories: { entries: Record<string, unknown>[] }[] };
  copy.repositories[repository]!.entries[entry] = change(copy.repositories[repository]!.entries[entry]!);
  return copy as unknown as OrganizationTrustMapInput;
}

test("the checked-in private and public maps are written byte for byte", () => {
  const result = createOrganizationTrustMap(input());
  assert.deepEqual(result.problems, []);
  assert.equal(organizationTrustMapJson(result.map!), copied("map.json"));
  assert.equal(organizationTrustMapJson(result.publicMap!), copied("public-map.json"));
  assert.equal(organizationTrustMapHtml(result.map!), copied("map.html"));
});

test("the private counts and statuses match the pinned expectations", () => {
  const result = createOrganizationTrustMap(input());
  assert.deepEqual(result.map?.counts, {
    repositories: 2,
    entries: 6,
    verified: 2,
    unverified: 1,
    failed: 1,
    unknown: 2,
    evidenceVerified: 4,
    evidenceTotal: 5,
    unknowns: 3,
    unknownsOpen: 2,
    unknownsResolved: 1,
    withheldRepositories: 0,
    withheldEntries: 0,
  });
  assert.deepEqual(result.map?.repositories.map((repository) => repository.namespace), ["atlas", "beacon"]);
  assert.deepEqual(result.map?.repositories.flatMap((repository) => repository.entries.map((entry) => `${entry.id}:${entry.status}`)), [
    "atlas/api-errors:unverified",
    "atlas/billing:unknown",
    "atlas/docs-home:verified",
    "atlas/pricing:failed",
    "beacon/pricing:verified",
    "beacon/security:unknown",
  ]);
});

test("the public variant keeps only published entries and never renders restricted metadata", () => {
  const result = createOrganizationTrustMap(input());
  const publicMap = result.publicMap!;
  assert.equal(publicMap.variant, "public");
  assert.deepEqual(publicMap.counts, {
    repositories: 1,
    entries: 3,
    verified: 1,
    unverified: 1,
    failed: 1,
    unknown: 0,
    evidenceVerified: 2,
    evidenceTotal: 3,
    unknowns: 1,
    unknownsOpen: 0,
    unknownsResolved: 1,
    withheldRepositories: 1,
    withheldEntries: 3,
  });
  const json = organizationTrustMapJson(publicMap);
  const html = organizationTrustMapHtml(publicMap);
  for (const hidden of ["atlas/billing", "Billing and refunds", "docs/billing.md", "Refund rules are undecided.", "ev-billing-test", "ev-refund-test", "beacon", "Beacon Trust Bundle", "Beacon pricing record", "security/model.md", "Threat model is unpublished.", "ev-beacon-test"]) {
    assert.equal(json.includes(hidden), false, `public JSON hides ${hidden}`);
    assert.equal(html.includes(hidden), false, `public HTML hides ${hidden}`);
  }
  assert.equal(json.includes("atlas/docs-home"), true);
  assert.equal(html.includes("3 entries withheld"), true);
});

test("a shared local id stays distinct through the namespace", () => {
  const result = createOrganizationTrustMap(input());
  const privateIds = result.map!.repositories.flatMap((repository) => repository.entries.map((entry) => entry.id));
  assert.equal(new Set(privateIds).size, privateIds.length);
  assert.deepEqual(privateIds.filter((id) => id.endsWith("/pricing")), ["atlas/pricing", "beacon/pricing"]);
  const publicIds = result.publicMap!.repositories.flatMap((repository) => repository.entries.map((entry) => entry.id));
  assert.deepEqual(publicIds, ["atlas/api-errors", "atlas/docs-home", "atlas/pricing"]);
});

test("two repositories may not merge into one namespace", () => {
  const fixture = structuredClone(input()) as unknown as { repositories: { namespace: string }[] };
  fixture.repositories[0]!.namespace = "atlas";
  const result = createOrganizationTrustMap(fixture as unknown as OrganizationTrustMapInput);
  assert.equal(result.map, undefined);
  assert.equal(result.publicMap, undefined);
  assert.deepEqual(result.problems.map((problem) => `${problem.path} ${problem.code}`), [
    "/repositories/1/namespace organization-trust-map.duplicate-namespace",
  ]);
});

test("the map combines exactly two repositories", () => {
  const fixture = { ...input(), public: [] };
  assert.deepEqual(codesOf({ ...fixture, repositories: [fixture.repositories[0]] }), ["organization-trust-map.repositories"]);
  assert.deepEqual(codesOf({ ...fixture, repositories: [...fixture.repositories, fixture.repositories[0]] }), [
    "organization-trust-map.repositories",
    "organization-trust-map.duplicate-namespace",
  ]);
});

test("evidence alone decides verification, and a stale record never verifies", () => {
  const fixture = input();
  assert.equal(entryOf(fixture, "atlas/docs-home").status, "verified");
  const stale = entryOf(fixture, "atlas/api-errors");
  assert.equal(stale.status, "unverified");
  assert.deepEqual(stale.evidence.map((citation) => citation.state), ["stale"]);
  assert.match(stale.reason, /1 of 1 cited evidence records are not verified/u);
  assert.equal(stale.unknown?.status, "resolved");
});

test("a declared unknown is never upgraded by verified evidence or a passed check", () => {
  const fixture = input();
  const billing = entryOf(fixture, "atlas/billing");
  assert.equal(billing.knowledge, "unknown");
  assert.deepEqual(billing.evidence.map((citation) => citation.state), ["verified"]);
  assert.equal(billing.verification?.status, "passed");
  assert.equal(billing.status, "unknown");
  assert.match(billing.reason, /evidence does not upgrade/u);
  assert.equal(billing.unknown?.status, "open");
});

test("a failed, timed-out, or rejected check fails the entry; an unrun check stays unknown", () => {
  const fixture = input();
  assert.equal(entryOf(fixture, "atlas/pricing").status, "failed");
  for (const status of ["timed-out", "rejected"] as const) {
    const changed = withEntry(fixture, 1, 0, (entry) => ({ ...entry, verification: { check: "check-pricing", status } }));
    assert.equal(entryOf(changed, "atlas/pricing").status, "failed");
  }
  const unrun = withEntry(fixture, 1, 0, (entry) => ({ ...entry, verification: { check: "check-pricing", status: "unrun" } }));
  const entry = entryOf(unrun, "atlas/pricing");
  assert.equal(entry.status, "unknown");
  assert.match(entry.reason, /has not run/u);
});

test("no evidence stays unknown, and a passed check without evidence stays unverified", () => {
  const fixture = input();
  const security = entryOf(fixture, "beacon/security");
  assert.equal(security.status, "unknown");
  assert.deepEqual(security.evidence, []);
  assert.equal(security.unknown?.status, "open");
  assert.equal(security.unknown?.evidence?.state, "missing");
  const checked = withEntry(fixture, 0, 0, (entry) => ({ ...entry, knowledge: "not-applicable", verification: { check: "check-security", status: "passed" } }));
  const entry = entryOf(checked, "beacon/security");
  assert.equal(entry.status, "unverified");
  assert.match(entry.reason, /no evidence record is cited/u);
});

test("an unknown without a needed id stays open and names no citation", () => {
  const fixture = withEntry(input(), 0, 0, (entry) => ({ ...entry, knowledge: "not-applicable", unknown: { reason: "No owner is recorded." } }));
  const entry = entryOf(fixture, "beacon/security");
  assert.deepEqual(entry.unknown, { reason: "No owner is recorded.", status: "open" });
});

test("a citation prints a source only for a credential-free https origin", () => {
  const fixture = structuredClone(input()) as unknown as { evidence: { id: string; source: { origin: string } }[] };
  fixture.evidence[0]!.source.origin = "http://ci.example.org/runs/101";
  const entry = entryOf(fixture as unknown as OrganizationTrustMapInput, "atlas/docs-home");
  assert.equal(entry.evidence[0]?.state, "verified");
  assert.equal(entry.evidence[0]?.source, undefined);
});

test("reversing every input array gives the same bytes", () => {
  const fixture = input();
  const reversed: OrganizationTrustMapInput = {
    ...fixture,
    public: [...fixture.public].reverse(),
    repositories: [...fixture.repositories].reverse().map((repository) => ({
      ...repository,
      entries: [...repository.entries].reverse().map((entry) => ({ ...entry, evidence: [...entry.evidence].reverse(), scope: [...entry.scope].reverse() })),
    })),
    evidence: [...fixture.evidence].reverse(),
  };
  assert.deepEqual(createOrganizationTrustMap(reversed).problems, []);
  assert.equal(organizationTrustMapJson(createOrganizationTrustMap(reversed).map!), organizationTrustMapJson(createOrganizationTrustMap(fixture).map!));
  assert.equal(organizationTrustMapJson(createOrganizationTrustMap(reversed).publicMap!), organizationTrustMapJson(createOrganizationTrustMap(fixture).publicMap!));
});

test("scope limits sort by kind then value", () => {
  const fixture = withEntry(input(), 1, 0, (entry) => ({
    ...entry,
    scope: [{ kind: "version", value: "v2" }, { kind: "platform", value: "web" }, { kind: "platform", value: "api" }],
  }));
  assert.deepEqual(entryOf(fixture, "atlas/pricing").scope, [
    { kind: "platform", value: "api" },
    { kind: "platform", value: "web" },
    { kind: "version", value: "v2" },
  ]);
});

test("the HTML page escapes every value it prints", () => {
  const fixture = withEntry(input(), 1, 0, (entry) => ({ ...entry, title: "<script>alert('x')</script> & co" }));
  const html = organizationTrustMapHtml(createOrganizationTrustMap(fixture).map!);
  assert.equal(html.includes("<script>alert"), false);
  assert.equal(html.includes("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; co"), true);
});

test("an unpublished selection leaves a public repository's empty list and its counts", () => {
  const fixture = { ...input(), public: [] };
  const result = createOrganizationTrustMap(fixture);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.publicMap?.repositories.map((repository) => [repository.namespace, repository.entries.length]), [["atlas", 0]]);
  assert.equal(result.publicMap?.counts.withheldEntries, 6);
  const html = organizationTrustMapHtml(result.publicMap!);
  assert.equal(html.includes("No repository is published"), false);
  assert.equal(html.includes("6 entries withheld"), true);
});

test("a top-level value that is not an object is refused", () => {
  assert.deepEqual(codesOf(null), ["organization-trust-map.version"]);
  assert.deepEqual(pathsOf("map"), [""]);
  assert.deepEqual(codesOf({ ...input(), version: 2 }), ["organization-trust-map.version"]);
  assert.deepEqual(codesOf({ ...input(), extra: true }), ["organization-trust-map.unknown-key"]);
  assert.deepEqual(pathsOf({ ...input(), extra: true }), ["/extra"]);
});

test("the day and freshness limit are validated", () => {
  assert.deepEqual(codesOf({ ...input(), asOf: "2026-13-01" }), ["organization-trust-map.as-of"]);
  assert.deepEqual(codesOf({ ...input(), asOf: 20261204 }), ["organization-trust-map.as-of"]);
  assert.deepEqual(codesOf({ ...input(), maxAgeDays: -1 }), ["organization-trust-map.max-age"]);
  assert.deepEqual(codesOf({ ...input(), maxAgeDays: 1.5 }), ["organization-trust-map.max-age"]);
});

test("repository fields are validated", () => {
  const fixture = { ...input(), public: [] };
  const only = (change: (repository: TrustMapRepositoryInput) => unknown): readonly string[] =>
    codesOf({ ...fixture, repositories: [change(structuredClone(fixture.repositories[0]!)), structuredClone(fixture.repositories[1]!)] });
  assert.deepEqual(only((repository) => ({ ...repository, namespace: "" })), ["organization-trust-map.namespace"]);
  assert.deepEqual(only((repository) => ({ ...repository, namespace: "a/b" })), ["organization-trust-map.namespace"]);
  assert.deepEqual(only((repository) => ({ ...repository, namespace: "a b" })), ["organization-trust-map.namespace"]);
  assert.deepEqual(only((repository) => ({ ...repository, title: "" })), ["organization-trust-map.repository"]);
  assert.deepEqual(only((repository) => ({ ...repository, snapshot: "" })), ["organization-trust-map.snapshot"]);
  assert.deepEqual(only((repository) => ({ ...repository, public: "yes" })), ["organization-trust-map.repository"]);
  assert.deepEqual(only((repository) => ({ ...repository, entries: "none" })), ["organization-trust-map.entry"]);
  assert.deepEqual(only((repository) => ({ ...repository, entries: [null] })), ["organization-trust-map.entry"]);
  assert.deepEqual(codesOf({ ...fixture, repositories: [{ namespace: "solo" }, null] }), [
    "organization-trust-map.entry",
    "organization-trust-map.snapshot",
    "organization-trust-map.repository",
    "organization-trust-map.repository",
  ]);
});

test("entry fields are validated", () => {
  const fixture = { ...input(), public: [] };
  const only = (change: (entry: Record<string, unknown>) => Record<string, unknown>): readonly string[] =>
    codesOf(withEntry(fixture, 1, 0, change));
  assert.deepEqual(only((entry) => ({ ...entry, id: "" })), ["organization-trust-map.entry"]);
  assert.deepEqual(only((entry) => ({ ...entry, title: "" })), ["organization-trust-map.entry"]);
  assert.deepEqual(only((entry) => ({ ...entry, source: { file: "../x.md", line: 1, column: 1, endLine: 1, endColumn: 1 } })), ["organization-trust-map.source"]);
  assert.deepEqual(only((entry) => ({ ...entry, source: { file: "x.md", line: 3, column: 1, endLine: 2, endColumn: 1 } })), ["organization-trust-map.source"]);
  assert.deepEqual(only((entry) => ({ ...entry, knowledge: "trusted" })), ["organization-trust-map.knowledge"]);
  assert.deepEqual(only((entry) => ({ ...entry, scope: [{ kind: "owner", value: "x" }] })), ["organization-trust-map.scope"]);
  assert.deepEqual(only((entry) => ({ ...entry, scope: [{ kind: "platform", value: "" }] })), ["organization-trust-map.scope"]);
  assert.deepEqual(only((entry) => ({ ...entry, scope: "none" })), ["organization-trust-map.scope"]);
  assert.deepEqual(only((entry) => ({ ...entry, evidence: ["ev", "ev"] })), ["organization-trust-map.evidence"]);
  assert.deepEqual(only((entry) => ({ ...entry, evidence: [""] })), ["organization-trust-map.evidence"]);
  assert.deepEqual(only((entry) => ({ ...entry, verification: "passed" })), ["organization-trust-map.verification"]);
  assert.deepEqual(only((entry) => ({ ...entry, verification: { check: "", status: "passed" } })), ["organization-trust-map.verification"]);
  assert.deepEqual(only((entry) => ({ ...entry, verification: { check: "check", status: "maybe" } })), ["organization-trust-map.verification"]);
  assert.deepEqual(only((entry) => ({ ...entry, unknown: "none" })), ["organization-trust-map.unknown"]);
  assert.deepEqual(only((entry) => ({ ...entry, unknown: { reason: "" } })), ["organization-trust-map.unknown"]);
  assert.deepEqual(only((entry) => ({ ...entry, unknown: { reason: "why", neededEvidence: "" } })), ["organization-trust-map.unknown"]);
});

test("the public selection is validated against the namespaces and policy", () => {
  const fixture = input();
  assert.deepEqual(codesOf({ ...fixture, public: "atlas" }), ["organization-trust-map.public"]);
  assert.deepEqual(codesOf({ ...fixture, public: [""] }), ["organization-trust-map.public"]);
  assert.deepEqual(codesOf({ ...fixture, public: ["atlas/docs-home", "atlas/docs-home"] }), ["organization-trust-map.duplicate-public"]);
  assert.deepEqual(codesOf({ ...fixture, public: ["beacon/pricing"] }), ["organization-trust-map.restricted-public"]);
  assert.deepEqual(codesOf({ ...fixture, public: ["atlas/missing"] }), ["organization-trust-map.unknown-public"]);
  assert.deepEqual(codesOf({ ...fixture, public: ["atlas/docs-home"], repositories: "two" }), [
    "organization-trust-map.repositories",
  ]);
});

test("the evidence list is validated", () => {
  const fixture = input();
  assert.deepEqual(codesOf({ ...fixture, evidence: "none" }), ["organization-trust-map.evidence"]);
  const broken = structuredClone(fixture) as unknown as { evidence: Record<string, unknown>[] };
  broken.evidence[0] = { id: "", source: { kind: "test", origin: "https://ci.example.org" }, snapshot: "atlas" };
  assert.deepEqual(codesOf(broken), ["organization-trust-map.evidence"]);
  const duplicate = structuredClone(fixture) as unknown as { evidence: { id: string }[] };
  duplicate.evidence[1]!.id = duplicate.evidence[0]!.id;
  const result = createOrganizationTrustMap(duplicate);
  assert.deepEqual(result.problems.map((problem) => problem.path), ["/evidence/1/id"]);
});

test("the private map is canonical JSON with one trailing LF", () => {
  const map = createOrganizationTrustMap(input()).map!;
  const json = organizationTrustMapJson(map);
  assert.equal(json.endsWith("\n"), true);
  assert.equal(json.endsWith("\n\n"), false);
  assert.equal(json, `${canonicalJson(map)}\n`);
});
