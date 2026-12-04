// acc-030-consumer-sdk contract: the checked-in snapshots verify offline, the expected diff pins every field and
// entry change in a fixed order, and the tampered, missing, and version-mismatch fixtures each name the failure
// they must produce. This case computes the diff itself, so the fixtures stand before the SDK lands.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { PortableKnowledgeBundle } from "../src/contracts/knowledge.ts";
import { CONSUMER_SDK_VERSION } from "../src/contracts/version.ts";
import { verifyPortableKnowledgeBundle } from "../src/knowledge/bundle.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/consumer-sdk/", import.meta.url));

interface Wrapper {
  readonly document: PortableKnowledgeBundle;
  readonly files: Readonly<Record<string, string>>;
}

interface Expected {
  readonly version: number;
  readonly baseline: string;
  readonly current: string;
  readonly identical: boolean;
  readonly fields: readonly { readonly path: string; readonly change: string; readonly from?: string; readonly to?: string }[];
  readonly entries: readonly { readonly path: string; readonly change: string }[];
}

/** Reads one checked-in fixture. */
function fixture(name: string): Wrapper {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as Wrapper;
}

/** Verifies a wrapper the way a consumer does, returning its manifest or failing the test. */
function verified(name: string): PortableKnowledgeBundle {
  const wrapper = fixture(name);
  const result = verifyPortableKnowledgeBundle(wrapper.document, new Map(Object.entries(wrapper.files)));
  assert.deepEqual(result.problems, [], `${name} verifies offline`);
  assert.ok(result.bundle !== undefined);
  return result.bundle;
}

/** A field change, or nothing when the values match. */
function field(path: string, from: string, to: string) {
  return from === to ? [] : [{ path, change: "changed", from, to }];
}

/** The expected diff, computed without the SDK. */
function diff(a: PortableKnowledgeBundle, b: PortableKnowledgeBundle) {
  const fields = [
    ...field("artifacts", a.artifacts.map((entry) => entry.path).join(","), b.artifacts.map((entry) => entry.path).join(",")),
    ...field("evidence.sha256", a.evidence.sha256, b.evidence.sha256),
    ...field("graph.sha256", a.graph.sha256, b.graph.sha256),
    ...field("policy.audiences", a.policy.audiences.join(","), b.policy.audiences.join(",")),
    ...field("policy.public", String(a.policy.public), String(b.policy.public)),
    ...field("source.identity.build", a.source.identity.build, b.source.identity.build),
    ...field("source.identity.commit", a.source.identity.commit, b.source.identity.commit),
    ...field("source.identity.id", a.source.identity.id, b.source.identity.id),
    ...field("source.snapshot", a.source.snapshot, b.source.snapshot),
  ].sort((x, y) => (x.path < y.path ? -1 : 1));
  const before = new Map(a.entries.map((entry) => [entry.path, entry]));
  const after = new Map(b.entries.map((entry) => [entry.path, entry]));
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const entries: { path: string; change: string; from?: PortableKnowledgeBundle["entries"][number]; to?: PortableKnowledgeBundle["entries"][number] }[] = [];
  for (const path of paths) {
    const from = before.get(path);
    const to = after.get(path);
    if (from === undefined && to !== undefined) entries.push({ path, change: "added", to });
    else if (to === undefined && from !== undefined) entries.push({ path, change: "removed", from });
    else if (from !== undefined && to !== undefined && JSON.stringify(from) !== JSON.stringify(to)) entries.push({ path, change: "changed", from, to });
  }
  return {
    version: CONSUMER_SDK_VERSION,
    baseline: a.source.snapshot,
    current: b.source.snapshot,
    identical: fields.length === 0 && entries.length === 0,
    fields,
    entries,
  };
}

test("#1615 the checked-in snapshots verify and match the canonical manifest text", () => {
  const a = verified("snapshot-a.json");
  verified("snapshot-b.json");
  assert.equal(a.version, 1);
  assert.equal(a.policy.public, false);
  assert.deepEqual(a.entries.map((entry) => entry.path), ["data/install.json", "evidence.json", "graph.json", "pages/install.html"]);
  const canonical = readFileSync(join(DIR, "snapshot-a.canonical.json"), "utf8");
  assert.ok(canonical.endsWith("\n"), "the canonical manifest ends with one LF");
  assert.equal(JSON.parse(canonical).id, a.id);
});

test("#1615 the checked-in expected diff is exactly the version-1 comparison", () => {
  const expected = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as Expected;
  assert.equal(expected.version, CONSUMER_SDK_VERSION);
  assert.equal(expected.identical, false);
  assert.deepEqual(diff(verified("snapshot-a.json"), verified("snapshot-b.json")), expected);
  assert.deepEqual(expected.fields.map((entry) => entry.path), [...expected.fields.map((entry) => entry.path)].sort());
  assert.deepEqual(expected.entries.map((entry) => entry.path), [...expected.entries.map((entry) => entry.path)].sort());
  assert.deepEqual(
    expected.entries.map((entry) => `${entry.change} ${entry.path}`),
    [
      "removed data/install.json",
      "changed evidence.json",
      "changed graph.json",
      "changed pages/install.html",
      "added pages/setup.html",
    ],
  );
});

test("#1615 the tampered, missing, and version-mismatch fixtures fail for their own reason", () => {
  const tampered = fixture("tampered.json");
  assert.deepEqual(
    verifyPortableKnowledgeBundle(tampered.document, new Map(Object.entries(tampered.files))).problems.map(({ path, code }) => ({ path, code })),
    [{ path: "/entries/3/sha256", code: "knowledge-bundle.content-mismatch" }],
  );

  const missing = fixture("missing.json");
  assert.deepEqual(
    verifyPortableKnowledgeBundle(missing.document, new Map(Object.entries(missing.files))).problems.map(({ path, code }) => ({ path, code })),
    [{ path: "/entries/2", code: "knowledge-bundle.missing-content" }],
  );

  const mismatch = fixture("version-mismatch.json");
  assert.deepEqual(
    verifyPortableKnowledgeBundle(mismatch.document, new Map(Object.entries(mismatch.files))).problems.map(({ path, code }) => ({ path, code })),
    [{ path: "/version", code: "knowledge-bundle.version" }],
  );
});
