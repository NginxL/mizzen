// acc-030-producer-sdk contract: the checked-in fixture is self-consistent. Its change input is the Verified Change
// Envelope contract's own valid case, so the canonical bytes are byte-identical, and its bundle input pins the
// manifest bytes, entry hashes, and artifacts the installed-package case reads. The invalid input pins one positioned
// problem for each contract, so a failure case cannot be dropped without a test failing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { KnowledgeBundleEntry, KnowledgeBundleReference } from "../src/contracts/knowledge.ts";
import { buildPortableKnowledgeBundle, knowledgeBundleText } from "../src/knowledge/bundle.ts";
import { canonicalChangeEnvelope, parseChangeEnvelope } from "../src/verified-change/envelope.ts";
import type { ProducerBundleInput, ProducerChangeInput } from "../src/contracts/producer.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/producer-sdk/", import.meta.url));

interface ExpectedProblem {
  readonly path: string;
  readonly code: string;
}

interface Expected {
  readonly change: { readonly id: string; readonly canonical: string; readonly problems: readonly ExpectedProblem[] };
  readonly invalidChange: { readonly fixture: string; readonly problems: readonly ExpectedProblem[] };
  readonly bundle: {
    readonly id: string;
    readonly manifest: string;
    readonly entries: readonly Pick<KnowledgeBundleEntry, "path" | "sha256" | "bytes">[];
    readonly artifacts: readonly KnowledgeBundleReference[];
  };
  readonly invalidBundle: { readonly fixture: string; readonly problems: readonly ExpectedProblem[] };
}

/** Reads one checked-in fixture. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** The problem pairs a result reports, in order. */
function problems(result: { readonly problems: readonly ExpectedProblem[] }): readonly ExpectedProblem[] {
  return result.problems.map(({ path, code }) => ({ path, code }));
}

/** Assembles the fixture's change the way the producer contract describes, with no derived id. */
function changeDocument(change: ProducerChangeInput): unknown {
  return {
    version: 1,
    source: change.source,
    base: { files: change.base },
    target: { files: change.target },
    scope: change.scope,
    evidence: change.evidence,
    acceptance: change.acceptance,
  };
}

test("the producer fixture gives the expected canonical change and the envelope contract's own bytes", () => {
  const expected = fixture<Expected>("expected.json");
  const change = fixture<{ change: ProducerChangeInput }>("valid.json").change;
  const parsed = parseChangeEnvelope(changeDocument(change));
  assert.deepEqual(problems(parsed), expected.change.problems);
  assert.ok(parsed.envelope !== undefined);
  assert.equal(parsed.envelope.id, expected.change.id);
  const canonical = canonicalChangeEnvelope(parsed.envelope);
  assert.equal(canonical, readFileSync(join(DIR, expected.change.canonical), "utf8"));
  assert.equal(
    canonical,
    readFileSync(join(DIR, "..", "verified-change-spec", "valid.canonical.json"), "utf8"),
    "the producer fixture is the envelope contract's valid case",
  );
});

test("the producer fixture gives the expected canonical bundle and entry hashes", () => {
  const expected = fixture<Expected>("expected.json");
  const bundle = fixture<{ bundle: ProducerBundleInput }>("valid.json").bundle;
  const built = buildPortableKnowledgeBundle(bundle);
  assert.deepEqual(problems(built), []);
  assert.ok(built.bundle !== undefined && built.files !== undefined);
  assert.equal(built.bundle.id, expected.bundle.id);
  assert.equal(knowledgeBundleText(built.bundle), readFileSync(join(DIR, expected.bundle.manifest), "utf8"));
  assert.deepEqual(
    built.bundle.entries.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })),
    expected.bundle.entries,
  );
  assert.deepEqual(built.bundle.artifacts, expected.bundle.artifacts);
  assert.deepEqual(built.bundle.artifacts.map((entry) => entry.path), ["pages/install.html"]);
});

test("the producer fixture refuses a change that cites absent evidence and a public bundle with a private file", () => {
  const expected = fixture<Expected>("expected.json");
  const invalid = fixture<{ change: ProducerChangeInput; bundle: ProducerBundleInput }>("invalid.json");
  const change = parseChangeEnvelope(changeDocument(invalid.change));
  assert.equal(change.envelope, undefined);
  assert.deepEqual(problems(change), expected.invalidChange.problems);
  for (const problem of change.problems) assert.ok(problem.message.length > 0, "a problem says what to write instead");

  const bundle = buildPortableKnowledgeBundle(invalid.bundle);
  assert.equal(bundle.bundle, undefined);
  assert.deepEqual(problems(bundle), expected.invalidBundle.problems);
  for (const problem of bundle.problems) assert.ok(problem.message.length > 0, "a problem says what to write instead");
});
