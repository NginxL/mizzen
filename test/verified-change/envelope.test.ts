// acc-030-verified-change-spec-2: two producers give one canonical envelope, and a missing base or an
// invalid scope is refused at its own JSON Pointer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ChangeEnvelope } from "../../src/contracts/edit-transaction.ts";
import { canonicalChangeEnvelope, parseChangeEnvelope } from "../../src/verified-change/envelope.ts";

const DIR = new URL("../fixtures/verified-change/verified-change-spec/", import.meta.url);

/** Reads one fixture as decoded JSON. */
function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(name, DIR), "utf8"));
}

/** Parses a fixture that must be valid and returns its envelope. */
function envelopeOf(name: string): ChangeEnvelope {
  const result = parseChangeEnvelope(fixture(name));
  assert.deepEqual(result.problems, []);
  assert.ok(result.envelope !== undefined);
  return result.envelope;
}

test("a valid envelope parses to the checked-in canonical bytes and id", () => {
  const expected = JSON.parse(readFileSync(new URL("expected.json", DIR), "utf8")) as {
    cases: { fixture: string; id?: string; canonical?: string }[];
  };
  const valid = expected.cases.find((entry) => entry.fixture === "valid.json");
  assert.ok(valid?.id !== undefined && valid.canonical !== undefined, "the fixture names its id and canonical file");
  const envelope = envelopeOf("valid.json");
  assert.equal(envelope.id, valid.id);
  assert.equal(canonicalChangeEnvelope(envelope), readFileSync(new URL(valid.canonical, DIR), "utf8"));
  assert.ok(canonicalChangeEnvelope(envelope).endsWith("}\n"), "canonical text ends in one LF");
});

test("two producers that assemble the same change in different orders give the same bytes", () => {
  const raw = fixture("valid.json") as Record<string, any>;
  const first = parseChangeEnvelope({
    ...raw,
    scope: {
      ...raw.scope,
      pages: ["/guide/install/", "/guide/setup/"],
      files: ["docs/guide/install.md"],
    },
    evidence: [...raw.evidence].reverse(),
    acceptance: [...raw.acceptance].reverse().map((entry: any) => ({
      ...entry,
      evidence: entry.evidence === undefined ? undefined : [...entry.evidence].reverse(),
    })),
  });
  const second = parseChangeEnvelope(raw);
  assert.deepEqual(first.problems, []);
  assert.deepEqual(second.problems, []);
  assert.equal(
    canonicalChangeEnvelope(first.envelope!),
    canonicalChangeEnvelope(second.envelope!),
  );
  assert.equal(first.envelope!.id, second.envelope!.id);
});

test("a missing base is refused at /base with a stable code", () => {
  const result = parseChangeEnvelope(fixture("missing-base.json"));
  assert.equal(result.envelope, undefined);
  assert.deepEqual(
    result.problems.map(({ path, code }) => ({ path, code })),
    [{ path: "/base", code: "change-envelope.missing-base" }],
  );
});

test("an empty page and an escaping file are refused at their own scope entries", () => {
  const result = parseChangeEnvelope(fixture("invalid-scope.json"));
  assert.equal(result.envelope, undefined);
  assert.deepEqual(
    result.problems.map(({ path, code }) => ({ path, code })),
    [
      { path: "/scope/pages/0", code: "change-envelope.invalid-scope" },
      { path: "/scope/files/0", code: "change-envelope.invalid-scope" },
    ],
  );
});

test("a supplied snapshot id or envelope id that differs from the derived one is refused", () => {
  const raw = fixture("valid.json") as Record<string, any>;
  const wrongSnapshot = parseChangeEnvelope({ ...raw, base: { ...raw.base, id: "0".repeat(64) } });
  assert.deepEqual(wrongSnapshot.problems.map(({ path, code }) => ({ path, code })), [
    { path: "/base/id", code: "change-envelope.snapshot-id" },
  ]);
  const wrongId = parseChangeEnvelope({ ...raw, id: "f".repeat(64) });
  assert.deepEqual(wrongId.problems.map(({ path, code }) => ({ path, code })), [
    { path: "/id", code: "change-envelope.id" },
  ]);
});

test("a duplicate id and a citation to absent evidence are refused", () => {
  const raw = fixture("valid.json") as Record<string, any>;
  const duplicate = parseChangeEnvelope({
    ...raw,
    evidence: [raw.evidence[0], raw.evidence[0]],
  });
  assert.deepEqual(duplicate.problems.map(({ path, code }) => ({ path, code })), [
    { path: "/evidence/1/id", code: "change-envelope.duplicate-id" },
  ]);
  const unknown = parseChangeEnvelope({
    ...raw,
    acceptance: [{ ...raw.acceptance[0], evidence: ["not-carried"] }],
  });
  assert.deepEqual(unknown.problems.map(({ path, code }) => ({ path, code })), [
    { path: "/acceptance/0/evidence", code: "change-envelope.evidence-unknown" },
  ]);
});

test("a source path that escapes the repository is refused", () => {
  const raw = fixture("valid.json") as Record<string, any>;
  const result = parseChangeEnvelope({ ...raw, source: { ...raw.source, path: "../outside.md" } });
  assert.deepEqual(result.problems.map(({ path, code }) => ({ path, code })), [
    { path: "/source/path", code: "change-envelope.invalid-source" },
  ]);
});

test("a padded-empty repository id, evidence ref, or acceptance field is refused", () => {
  const raw = fixture("valid.json") as Record<string, any>;
  const source = parseChangeEnvelope({ ...raw, source: { ...raw.source, repository: { ...raw.source.repository, id: " " } } });
  assert.deepEqual(source.problems.map(({ path, code }) => ({ path, code })), [
    { path: "/source/repository/id", code: "change-envelope.invalid-source" },
  ]);
  const evidence = parseChangeEnvelope({ ...raw, evidence: [{ ...raw.evidence[0], ref: " " }] });
  assert.deepEqual(evidence.problems.map(({ path, code }) => ({ path, code })), [
    { path: "/evidence/0/ref", code: "change-envelope.invalid-evidence" },
  ]);
  const acceptance = parseChangeEnvelope({ ...raw, acceptance: [{ ...raw.acceptance[0], check: " " }] });
  assert.deepEqual(acceptance.problems.map(({ path, code }) => ({ path, code })), [
    { path: "/acceptance/0/check", code: "change-envelope.invalid-acceptance" },
  ]);
});
