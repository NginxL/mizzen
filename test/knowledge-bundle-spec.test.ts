// acc-030-knowledge-bundle-spec contract: the checked-in fixture is self-consistent. The canonical manifest's id is
// the SHA-256 of its own body, and every entry hash matches the graph, evidence, or file bytes the input declares.
// This case deliberately imports no bundle module, so the contract stands before the writer lands.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { canonicalJson, sha256 } from "../src/data/lock.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/knowledge-bundle-spec/", import.meta.url));

interface ExpectedEntry {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

interface ExpectedProblem {
  readonly path: string;
  readonly code: string;
}

interface Expected {
  readonly id: string;
  readonly manifest: string;
  readonly entries: readonly ExpectedEntry[];
  readonly invalidInput: { readonly fixture: string; readonly problems: readonly ExpectedProblem[] };
  readonly invalidManifests: readonly { readonly fixture: string; readonly problems: readonly ExpectedProblem[] }[];
}

interface BundleInput {
  readonly graph: unknown;
  readonly evidence: unknown;
  readonly files: readonly { readonly path: string; readonly content: string }[];
}

/** Reads one checked-in fixture. */
function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(DIR, name), "utf8"));
}

/** The UTF-8 bytes of a string. */
function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

test("#1589 the checked-in bundle fixture has the expected id and entry hashes", () => {
  const expected = fixture("expected.json") as Expected;
  const input = fixture("valid.json") as BundleInput;
  const text = readFileSync(join(DIR, expected.manifest), "utf8");
  const manifest = JSON.parse(text) as {
    readonly id: string;
    readonly entries: readonly ExpectedEntry[];
    readonly [key: string]: unknown;
  };

  assert.ok(text.endsWith("\n"), "the canonical manifest ends with one LF");
  assert.equal(manifest.id, expected.id);
  const { id, ...body } = manifest;
  assert.equal(sha256(canonicalJson(body)), id, "the id is the hash of the manifest body");

  const bytesByPath = new Map<string, Uint8Array>();
  bytesByPath.set("graph.json", bytes(canonicalJson(input.graph)));
  bytesByPath.set("evidence.json", bytes(canonicalJson(input.evidence)));
  for (const file of input.files) bytesByPath.set(file.path, bytes(file.content));

  assert.deepEqual(manifest.entries.map(({ path, sha256: hash, bytes: size }) => ({ path, sha256: hash, bytes: size })), expected.entries);
  for (const entry of expected.entries) {
    const content = bytesByPath.get(entry.path);
    assert.ok(content !== undefined, `${entry.path} has checked-in content`);
    assert.equal(content.length, entry.bytes, `${entry.path} byte length`);
    assert.equal(sha256(content), entry.sha256, `${entry.path} hash`);
  }
});

test("#1589 the checked-in failure cases name stable problem codes", () => {
  const expected = fixture("expected.json") as Expected;
  const cases = [expected.invalidInput, ...expected.invalidManifests];
  assert.ok(cases.length >= 3, "the fixture covers input and manifest failures");
  for (const entry of cases) {
    assert.ok(fixture(entry.fixture) !== undefined, `${entry.fixture} is checked in`);
    assert.ok(entry.problems.length > 0, `${entry.fixture} names at least one problem`);
    for (const problem of entry.problems) {
      assert.match(problem.path, /^(?:|\/[A-Za-z0-9_~-]+(?:\/[A-Za-z0-9_~-]+)*)$/u, `${entry.fixture} path is a JSON Pointer`);
      assert.match(problem.code, /^knowledge-bundle\.[a-z-]+$/u, `${entry.fixture} code is stable`);
    }
  }
});
