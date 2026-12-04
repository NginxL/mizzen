// acc-030-consumer-sdk-2: the read-only consumer SDK reads a bundle directory without touching entry content,
// verifies every byte, and diffs two snapshots in one fixed order. A tampered byte, a missing entry, a version
// mismatch, an absent manifest, and non-JSON text each fail instead of returning an empty snapshot.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { KnowledgeSnapshotDiff, PortableKnowledgeBundle } from "../src/contracts/knowledge.ts";
import { KNOWLEDGE_BUNDLE_FILE, knowledgeBundleText } from "../src/knowledge/bundle.ts";
import {
  diffKnowledgeSnapshots,
  readKnowledgeSnapshot,
  verifyKnowledgeSnapshot,
} from "../src/knowledge/public.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/consumer-sdk/", import.meta.url));

interface Wrapper {
  readonly document: PortableKnowledgeBundle;
  readonly files: Readonly<Record<string, string>>;
}

/** Reads one checked-in wrapper. */
function fixture(name: string): Wrapper {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as Wrapper;
}

/** Writes a wrapper into a fresh directory, manifest first, so the test owns the bytes a consumer reads. */
function materialize(wrapper: Wrapper): string {
  const dir = mkdtempSync(join(tmpdir(), "consumer-sdk-"));
  writeFileSync(join(dir, KNOWLEDGE_BUNDLE_FILE), knowledgeBundleText(wrapper.document));
  for (const [path, text] of Object.entries(wrapper.files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

/** The problem pairs a result reports, in order. */
function problems(result: { readonly problems: readonly { readonly path: string; readonly code: string }[] }) {
  return result.problems.map(({ path, code }) => ({ path, code }));
}

test("#1617 the SDK reads and verifies both checked-in snapshots offline", async () => {
  const a = fixture("snapshot-a.json");
  const b = fixture("snapshot-b.json");
  const before = JSON.stringify(a.document);
  const one = materialize(a);
  const two = materialize(b);
  try {
    const read = await readKnowledgeSnapshot(one);
    assert.equal(read.version, 1);
    assert.deepEqual(read.problems, []);
    assert.equal(read.bundle?.id, a.document.id);
    assert.equal(JSON.stringify(a.document), before, "reading does not mutate the manifest");

    const verified = await verifyKnowledgeSnapshot(two);
    assert.deepEqual(verified.problems, []);
    assert.equal(verified.bundle?.source.snapshot, "snapshot-2026-06-01");
    assert.ok(verified.bundle !== undefined);
  } finally {
    rmSync(one, { recursive: true, force: true });
    rmSync(two, { recursive: true, force: true });
  }
});

test("#1617 the diff matches the checked-in expectation and stays deterministic", async () => {
  const a = fixture("snapshot-a.json");
  const b = fixture("snapshot-b.json");
  const one = materialize(a);
  const two = materialize(b);
  try {
    const baseline = (await verifyKnowledgeSnapshot(one)).bundle!;
    const current = (await verifyKnowledgeSnapshot(two)).bundle!;
    const diff = diffKnowledgeSnapshots(baseline, current);
    const expected = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as KnowledgeSnapshotDiff;
    assert.deepEqual(diff, expected);
    assert.deepEqual(diffKnowledgeSnapshots(baseline, current), diff, "the same pair gives the same report");
    assert.equal(diff.identical, false);
    assert.deepEqual(diffKnowledgeSnapshots(baseline, baseline), {
      version: 1,
      baseline: baseline.source.snapshot,
      current: baseline.source.snapshot,
      identical: true,
      fields: [],
      entries: [],
    });
  } finally {
    rmSync(one, { recursive: true, force: true });
    rmSync(two, { recursive: true, force: true });
  }
});

test("#1617 a tampered byte is refused at its entry", async () => {
  const dir = materialize(fixture("tampered.json"));
  try {
    const result = await verifyKnowledgeSnapshot(dir);
    assert.equal(result.bundle, undefined);
    assert.deepEqual(problems(result), [{ path: "/entries/3/sha256", code: "knowledge-bundle.content-mismatch" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1617 a missing entry is refused, and a manifest-only read never opens entries", async () => {
  const dir = materialize(fixture("missing.json"));
  const manifestOnly = materialize({ document: fixture("snapshot-a.json").document, files: {} });
  try {
    assert.deepEqual(problems(await verifyKnowledgeSnapshot(dir)), [{ path: "/entries/2", code: "knowledge-bundle.missing-content" }]);
    const read = await readKnowledgeSnapshot(manifestOnly);
    assert.deepEqual(read.problems, [], "read stops at the manifest");
    assert.ok(read.bundle !== undefined);
    assert.deepEqual(problems(await verifyKnowledgeSnapshot(manifestOnly)), [
      { path: "/entries/0", code: "knowledge-bundle.missing-content" },
      { path: "/entries/1", code: "knowledge-bundle.missing-content" },
      { path: "/entries/2", code: "knowledge-bundle.missing-content" },
      { path: "/entries/3", code: "knowledge-bundle.missing-content" },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(manifestOnly, { recursive: true, force: true });
  }
});

test("#1617 a version mismatch is refused at the manifest version", async () => {
  const dir = materialize(fixture("version-mismatch.json"));
  try {
    const result = await readKnowledgeSnapshot(dir);
    assert.equal(result.bundle, undefined);
    assert.deepEqual(problems(result), [{ path: "/version", code: "knowledge-bundle.version" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1617 an absent manifest and non-JSON text fail with their own codes", async () => {
  const empty = mkdtempSync(join(tmpdir(), "consumer-sdk-empty-"));
  const broken = mkdtempSync(join(tmpdir(), "consumer-sdk-broken-"));
  try {
    const missing = await readKnowledgeSnapshot(empty);
    assert.equal(missing.bundle, undefined);
    assert.deepEqual(problems(missing), [{ path: "", code: "consumer-sdk.missing" }]);

    writeFileSync(join(broken, KNOWLEDGE_BUNDLE_FILE), "{not json\n");
    const invalid = await verifyKnowledgeSnapshot(broken);
    assert.equal(invalid.bundle, undefined);
    assert.deepEqual(problems(invalid), [{ path: "", code: "consumer-sdk.invalid-json" }]);
  } finally {
    rmSync(empty, { recursive: true, force: true });
    rmSync(broken, { recursive: true, force: true });
  }
});
