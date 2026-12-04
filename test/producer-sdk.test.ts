// acc-030-producer-sdk-2: the SDK assembles a change from explicit snapshots and evidence, returns canonical bytes
// whatever order the input arrives in, refuses an invalid input with the contract's own positioned problems, and
// writes a bundle whose manifest can be verified offline. It reads the same checked-in fixture as the installed case.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PRODUCER_SDK_VERSION } from "../src/contracts/index.ts";
import type { ProducerBundleInput, ProducerChangeInput } from "../src/contracts/producer.ts";
import {
  canonicalChangeEnvelope,
  produceChangeEnvelope,
  produceKnowledgeBundle,
  verifyPortableKnowledgeBundle,
  writeKnowledgeBundle,
} from "../src/producer/index.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/producer-sdk/", import.meta.url));

interface ExpectedProblem {
  readonly path: string;
  readonly code: string;
}

interface Expected {
  readonly change: { readonly id: string; readonly canonical: string };
  readonly invalidChange: { readonly problems: readonly ExpectedProblem[] };
  readonly bundle: { readonly id: string; readonly manifest: string };
  readonly invalidBundle: { readonly problems: readonly ExpectedProblem[] };
}

/** Reads one checked-in fixture. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** The problem pairs a result reports, in order. */
function problems(result: { readonly problems: readonly ExpectedProblem[] }): readonly ExpectedProblem[] {
  return result.problems.map(({ path, code }) => ({ path, code }));
}

/** The same change with every map, list, and reference in the opposite order. */
function reversed(change: ProducerChangeInput): ProducerChangeInput {
  return {
    source: change.source,
    base: Object.fromEntries(Object.entries(change.base).reverse()),
    target: Object.fromEntries(Object.entries(change.target).reverse()),
    scope: {
      pages: [...change.scope.pages].reverse(),
      blocks: [...change.scope.blocks].reverse(),
      symbols: [...change.scope.symbols].reverse(),
      records: [...change.scope.records].reverse(),
      files: [...change.scope.files].reverse(),
    },
    evidence: [...change.evidence].reverse(),
    acceptance: [...change.acceptance].reverse().map((entry) => ({
      ...entry,
      ...(entry.evidence === undefined ? {} : { evidence: [...entry.evidence].reverse() }),
    })),
  };
}

test("#1616 the SDK assembles the checked-in change and gives byte-identical bytes in any order", () => {
  const expected = fixture<Expected>("expected.json");
  const change = fixture<{ change: ProducerChangeInput }>("valid.json").change;
  const first = produceChangeEnvelope(change);
  const second = produceChangeEnvelope(reversed(change));
  assert.deepEqual(problems(first), []);
  assert.deepEqual(problems(second), []);
  assert.ok(first.envelope !== undefined && second.envelope !== undefined && first.canonical !== undefined && second.canonical !== undefined);
  assert.equal(first.envelope.id, expected.change.id);
  assert.equal(second.envelope.id, first.envelope.id);
  assert.equal(second.canonical, first.canonical);
  assert.equal(first.canonical, readFileSync(join(DIR, expected.change.canonical), "utf8"));
  assert.equal(first.canonical, canonicalChangeEnvelope(first.envelope));
  assert.equal(PRODUCER_SDK_VERSION, 1);
});

test("#1616 the SDK refuses an invalid change with the envelope contract's positioned problems", () => {
  const expected = fixture<Expected>("expected.json");
  const change = fixture<{ change: ProducerChangeInput }>("invalid.json").change;
  const refused = produceChangeEnvelope(change);
  assert.equal(refused.envelope, undefined);
  assert.equal(refused.canonical, undefined);
  assert.deepEqual(problems(refused), expected.invalidChange.problems);
  for (const problem of refused.problems) assert.ok(problem.message.length > 0, "a problem says what to write instead");
});

test("#1616 the SDK produces and writes one bundle that verifies offline", async () => {
  const expected = fixture<Expected>("expected.json");
  const bundle = fixture<{ bundle: ProducerBundleInput }>("valid.json").bundle;
  const first = produceKnowledgeBundle(bundle);
  const second = produceKnowledgeBundle(bundle);
  assert.deepEqual(problems(first), []);
  assert.ok(first.bundle !== undefined && first.files !== undefined && first.manifest !== undefined);
  assert.equal(first.bundle.id, expected.bundle.id);
  assert.equal(first.manifest, readFileSync(join(DIR, expected.bundle.manifest), "utf8"));
  assert.equal(second.manifest, first.manifest);

  const one = mkdtempSync(join(tmpdir(), "producer-sdk-one-"));
  const two = mkdtempSync(join(tmpdir(), "producer-sdk-two-"));
  try {
    const written = await writeKnowledgeBundle(one, bundle);
    assert.deepEqual(problems(written), []);
    assert.equal(written.manifest, first.manifest);
    assert.deepEqual(problems(await writeKnowledgeBundle(two, bundle)), []);
    const files = readdirSync(one, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort();
    assert.ok(files.length >= 5, "the manifest and every entry are written");
    for (const file of files) {
      assert.deepEqual(readFileSync(join(two, file.slice(one.length + 1))), readFileSync(file), `${file} is written twice alike`);
    }

    const manifest = JSON.parse(readFileSync(join(one, "knowledge-bundle.json"), "utf8"));
    const contents = new Map<string, Uint8Array>();
    for (const entry of manifest.entries) contents.set(entry.path, readFileSync(join(one, entry.path)));
    const verified = verifyPortableKnowledgeBundle(manifest, contents);
    assert.deepEqual(problems(verified), []);
    assert.equal(verified.bundle?.id, first.bundle.id);
  } finally {
    rmSync(one, { recursive: true, force: true });
    rmSync(two, { recursive: true, force: true });
  }
});

test("#1616 the SDK refuses an invalid bundle and writes nothing", async () => {
  const expected = fixture<Expected>("expected.json");
  const bundle = fixture<{ bundle: ProducerBundleInput }>("invalid.json").bundle;
  const refused = produceKnowledgeBundle(bundle);
  assert.equal(refused.bundle, undefined);
  assert.equal(refused.manifest, undefined);
  assert.deepEqual(problems(refused), expected.invalidBundle.problems);
  for (const problem of refused.problems) assert.ok(problem.message.length > 0, "a problem says what to write instead");

  const dir = mkdtempSync(join(tmpdir(), "producer-sdk-invalid-"));
  try {
    assert.deepEqual(problems(await writeKnowledgeBundle(dir, bundle)), expected.invalidBundle.problems);
    assert.deepEqual(readdirSync(dir), [], "a refused bundle writes nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
