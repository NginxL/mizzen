// acc-030-consumer-sdk: the package is compiled into a temporary folder, then a clean project outside the repository
// reads, verifies, and diffs the checked-in snapshots. Every required failure is exercised from the installed
// artifact: a tampered byte, a missing entry, a version mismatch, an absent manifest, and non-JSON text. Reading and
// verifying write nothing.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Contracts from "../../src/contracts/index.ts";
import type * as ConsumerModule from "../../src/knowledge/public.ts";
import type { KnowledgeSnapshotDiff, PortableKnowledgeBundle } from "../../src/contracts/knowledge.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/consumer-sdk/", import.meta.url));

let installed: string;
let consumer: typeof ConsumerModule;
let contracts: typeof Contracts;

interface Wrapper {
  readonly document: PortableKnowledgeBundle;
  readonly files: Readonly<Record<string, string>>;
}

/** Reads one checked-in wrapper. */
function fixture(name: string): Wrapper {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as Wrapper;
}

/** Writes a wrapper into its own directory inside the clean project and returns that directory. */
function materialize(root: string, name: string, wrapper = fixture(name)): string {
  const dir = join(root, name.replace(/\.json$/u, ""));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "knowledge-bundle.json"), `${JSON.stringify(wrapper.document)}\n`);
  for (const [path, text] of Object.entries(wrapper.files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

/** Every file under `dir` with its bytes, so the test can prove nothing was written. */
function contents(dir: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(dir, path), readFileSync(path));
  }
  return files;
}

before(async () => {
  installed = mkdtempSync(join(tmpdir(), "consumer-sdk-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(installed, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(installed, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(installed, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(installed, "schema"), "dir");
  consumer = (await import(pathToFileURL(join(installed, "dist", "knowledge", "public.js")).href)) as typeof ConsumerModule;
  contracts = (await import(pathToFileURL(join(installed, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => rmSync(installed, { recursive: true, force: true }));

test("#1622 the installed package exposes the consumer SDK version and verifies a bundle offline", async () => {
  assert.equal(contracts.CONSUMER_SDK_VERSION, 1);
  const root = mkdtempSync(join(tmpdir(), "consumer-sdk-project-"));
  try {
    const dir = materialize(root, "snapshot-a.json");
    const before = contents(dir);
    const result = await consumer.verifyKnowledgeSnapshot(dir);
    assert.equal(result.version, 1);
    assert.deepEqual(result.problems, []);
    assert.equal(result.bundle?.id, fixture("snapshot-a.json").document.id);
    assert.deepEqual(contents(dir), before, "verifying writes nothing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#1622 the installed package diffs two snapshots in the checked-in order", async () => {
  const root = mkdtempSync(join(tmpdir(), "consumer-sdk-project-"));
  try {
    const one = materialize(root, "snapshot-a.json");
    const two = materialize(root, "snapshot-b.json");
    const read = await consumer.readKnowledgeSnapshot(one);
    assert.deepEqual(read.problems, []);
    const baseline = (await consumer.verifyKnowledgeSnapshot(one)).bundle!;
    const current = (await consumer.verifyKnowledgeSnapshot(two)).bundle!;
    const diff = consumer.diffKnowledgeSnapshots(baseline, current);
    const expected = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as KnowledgeSnapshotDiff;
    assert.deepEqual(diff, expected);
    assert.deepEqual(consumer.diffKnowledgeSnapshots(baseline, baseline).identical, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#1622 a tampered, missing, or mismatched bundle fails from the installed package", async () => {
  const root = mkdtempSync(join(tmpdir(), "consumer-sdk-project-"));
  try {
    const tampered = await consumer.verifyKnowledgeSnapshot(materialize(root, "tampered.json"));
    assert.deepEqual(tampered.problems.map(({ path, code }) => ({ path, code })), [
      { path: "/entries/3/sha256", code: "knowledge-bundle.content-mismatch" },
    ]);
    const missing = await consumer.verifyKnowledgeSnapshot(materialize(root, "missing.json"));
    assert.deepEqual(missing.problems.map(({ path, code }) => ({ path, code })), [
      { path: "/entries/2", code: "knowledge-bundle.missing-content" },
    ]);
    const mismatch = await consumer.readKnowledgeSnapshot(materialize(root, "version-mismatch.json"));
    assert.deepEqual(mismatch.problems.map(({ path, code }) => ({ path, code })), [
      { path: "/version", code: "knowledge-bundle.version" },
    ]);
    assert.equal(tampered.bundle, undefined);
    assert.equal(missing.bundle, undefined);
    assert.equal(mismatch.bundle, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#1622 an absent manifest and non-JSON text fail instead of returning an empty snapshot", async () => {
  const root = mkdtempSync(join(tmpdir(), "consumer-sdk-project-"));
  try {
    const empty = join(root, "empty");
    mkdirSync(empty);
    assert.deepEqual((await consumer.readKnowledgeSnapshot(empty)).problems.map(({ code }) => code), ["consumer-sdk.missing"]);

    const broken = join(root, "broken");
    mkdirSync(broken);
    writeFileSync(join(broken, "knowledge-bundle.json"), "{not json\n");
    assert.deepEqual((await consumer.verifyKnowledgeSnapshot(broken)).problems.map(({ code }) => code), ["consumer-sdk.invalid-json"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
