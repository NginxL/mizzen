// acc-030-change-conformance contract: the checked-in manifest names every required case, the version-1 schema
// accepts it and refuses another version, and each fixture still produces the declared outcome through the public
// parsers. This case reads the fixtures directly, so the contract stands before the runner lands.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import type { ChangeConformanceCaseResult, ChangeConformanceManifest } from "../src/contracts/verification.ts";
import { verifyPortableKnowledgeBundle } from "../src/knowledge/bundle.ts";
import { parseChangeEnvelope } from "../src/verified-change/envelope.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/change-conformance/", import.meta.url));
const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const schema = JSON.parse(readFileSync(new URL("../schema/change-conformance.schema.json", import.meta.url), "utf8")) as object;
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

/** Reads one checked-in fixture. */
function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(DIR, name), "utf8"));
}

/** Every problem code the named fixture reports through its public check. */
function codesOf(kind: string, value: unknown): readonly string[] {
  if (kind === "envelope") return parseChangeEnvelope(value).problems.map((problem) => problem.code);
  const wrapper = value as { readonly document: unknown; readonly files: Readonly<Record<string, string>> };
  const files = new Map(Object.entries(wrapper.files));
  return verifyPortableKnowledgeBundle(wrapper.document, files).problems.map((problem) => problem.code);
}

test("#1605 the checked-in manifest is version 1 and names every required case", () => {
  const manifest = fixture("change-conformance.json") as ChangeConformanceManifest;
  assert.equal(validate(manifest), true, JSON.stringify(validate.errors));
  assert.equal(manifest.version, 1);
  const ids = manifest.cases.map((entry) => entry.id);
  assert.deepEqual(ids, [...ids].sort(), "cases are sorted by id");
  assert.equal(new Set(ids).size, ids.length, "case ids are unique");
  assert.deepEqual(ids, ["invalid-envelope", "restricted-bundle", "tampered-envelope", "valid-envelope", "version-mismatch"]);
  for (const entry of manifest.cases) {
    assert.ok(fixture(entry.fixture) !== undefined, `${entry.fixture} is checked in`);
  }
});

test("#1605 the schema refuses another version, an unknown key, and an escaping fixture path", () => {
  const manifest = fixture("change-conformance.json") as ChangeConformanceManifest;
  assert.equal(validate({ ...manifest, version: 2 }), false);
  assert.equal(validate({ ...manifest, extra: true }), false);
  assert.equal(
    validate({ ...manifest, cases: [{ ...manifest.cases[0], fixture: "../outside.json" }] }),
    false,
  );
});

test("#1605 the expected report is the passed projection of every case", () => {
  const manifest = fixture("change-conformance.json") as ChangeConformanceManifest;
  const expected = fixture("expected.json") as { readonly version: number; readonly passed: boolean; readonly cases: readonly ChangeConformanceCaseResult[] };
  assert.equal(expected.version, 1);
  assert.equal(expected.passed, true);
  assert.deepEqual(
    expected.cases.map((entry) => entry.id),
    manifest.cases.map((entry) => entry.id),
  );
  for (const entry of expected.cases) assert.equal(entry.status, "passed");
});

test("#1605 every fixture produces the declared outcome and code", () => {
  const manifest = fixture("change-conformance.json") as ChangeConformanceManifest;
  const expected = fixture("expected.json") as { readonly cases: readonly ChangeConformanceCaseResult[] };
  for (const entry of manifest.cases) {
    const codes = codesOf(entry.kind, fixture(entry.fixture));
    const wanted = expected.cases.find((result) => result.id === entry.id)!;
    assert.deepEqual([...new Set(codes)].sort(), wanted.codes, `${entry.id} reports its declared codes`);
    if (entry.codes !== undefined) {
      for (const code of entry.codes) assert.ok(codes.includes(code), `${entry.id} reports ${code}`);
    }
  }
});

test("#1605 a restricted bundle verifies and keeps its byte out of the report", () => {
  const wrapper = fixture("restricted-bundle.json") as {
    readonly document: { readonly policy: { readonly public: boolean }; readonly entries: readonly { readonly visibility: string }[] };
    readonly files: Readonly<Record<string, string>>;
  };
  const verified = verifyPortableKnowledgeBundle(wrapper.document, new Map(Object.entries(wrapper.files)));
  assert.deepEqual(verified.problems, []);
  assert.ok(verified.bundle !== undefined);
  assert.equal(verified.bundle.policy.public, false);
  assert.ok(verified.bundle.entries.every((entry) => entry.visibility === "restricted"));
  assert.equal(JSON.stringify(fixture("expected.json")).includes("<!doctype html>"), false);
});
