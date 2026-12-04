// acc-030-producer-sdk: an external project that imports only the public SDK builds the checked-in change and
// bundle from explicit snapshots and evidence, passes conformance against the byte-level fixtures, verifies the
// written bundle offline, and gets a positioned diagnostic for an invalid input. The package is compiled into a
// temporary folder, so this exercises what a consumer installs, not the test sources.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { KnowledgeBundleEntry, KnowledgeBundleReference, PortableKnowledgeBundle } from "../../src/contracts/knowledge.ts";
import type { ProducerBundleInput, ProducerChangeInput } from "../../src/contracts/producer.ts";
import type * as ProducerModule from "../../src/producer/index.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/producer-sdk/", import.meta.url));
const ENVELOPE = fileURLToPath(new URL("../fixtures/verified-change/verified-change-spec/", import.meta.url));

interface ExpectedProblem {
  readonly path: string;
  readonly code: string;
}

interface Expected {
  readonly change: { readonly id: string; readonly canonical: string };
  readonly invalidChange: { readonly problems: readonly ExpectedProblem[] };
  readonly bundle: {
    readonly id: string;
    readonly manifest: string;
    readonly entries: readonly Pick<KnowledgeBundleEntry, "path" | "sha256" | "bytes">[];
    readonly artifacts: readonly KnowledgeBundleReference[];
  };
  readonly invalidBundle: { readonly problems: readonly ExpectedProblem[] };
}

let compiled: string;
let sdk: typeof ProducerModule;
let version: number;

/** Reads one checked-in fixture. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** The problem pairs a result reports, in order. */
function problems(result: { readonly problems: readonly ExpectedProblem[] }): readonly ExpectedProblem[] {
  return result.problems.map(({ path, code }) => ({ path, code }));
}

/** Every file under `dir`, relative and sorted. */
function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "producer-sdk-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  sdk = (await import(pathToFileURL(join(compiled, "dist", "producer", "index.js")).href)) as typeof ProducerModule;
  const contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as { PRODUCER_SDK_VERSION: number };
  version = contracts.PRODUCER_SDK_VERSION;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("the installed SDK builds the checked-in change and bundle and passes conformance", async () => {
  const expected = fixture<Expected>("expected.json");
  const input = fixture<{ change: ProducerChangeInput; bundle: ProducerBundleInput }>("valid.json");
  assert.equal(version, 1);

  const change = sdk.produceChangeEnvelope(input.change);
  assert.deepEqual(problems(change), []);
  assert.ok(change.envelope !== undefined && change.canonical !== undefined);
  assert.equal(change.envelope.id, expected.change.id);
  assert.equal(change.canonical, readFileSync(join(DIR, expected.change.canonical), "utf8"));
  assert.equal(
    change.canonical,
    readFileSync(join(ENVELOPE, "valid.canonical.json"), "utf8"),
    "one producer's bytes conform to the envelope contract's own fixture",
  );

  const bundle = sdk.produceKnowledgeBundle(input.bundle);
  assert.deepEqual(problems(bundle), []);
  assert.ok(bundle.bundle !== undefined && bundle.manifest !== undefined && bundle.files !== undefined);
  assert.equal(bundle.bundle.id, expected.bundle.id);
  assert.equal(bundle.manifest, readFileSync(join(DIR, expected.bundle.manifest), "utf8"));
  assert.deepEqual(
    bundle.bundle.entries.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })),
    expected.bundle.entries,
  );
  assert.deepEqual(bundle.bundle.artifacts, expected.bundle.artifacts);

  const project = mkdtempSync(join(tmpdir(), "producer-sdk-external-"));
  const second = mkdtempSync(join(tmpdir(), "producer-sdk-external-two-"));
  try {
    const written = await sdk.writeKnowledgeBundle(project, input.bundle);
    assert.deepEqual(problems(written), []);
    assert.equal(written.manifest, bundle.manifest);
    assert.deepEqual(problems(await sdk.writeKnowledgeBundle(second, input.bundle)), []);
    assert.deepEqual(files(second), files(project), "both writes name the same files");
    for (const file of files(project)) {
      assert.deepEqual(readFileSync(join(second, file)), readFileSync(join(project, file)), `${file} is byte-identical`);
    }

    const manifest = JSON.parse(readFileSync(join(project, "knowledge-bundle.json"), "utf8")) as PortableKnowledgeBundle;
    const contents = new Map<string, Uint8Array>();
    for (const entry of manifest.entries) contents.set(entry.path, readFileSync(join(project, entry.path)));
    const verified = sdk.verifyPortableKnowledgeBundle(manifest, contents);
    assert.deepEqual(problems(verified), []);
    assert.equal(verified.bundle?.id, expected.bundle.id);
    assert.deepEqual(sdk.readPortableKnowledgeBundle(manifest).problems, []);
  } finally {
    rmSync(project, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});

test("the installed SDK refuses an invalid input with the same positioned diagnostic and writes nothing", async () => {
  const expected = fixture<Expected>("expected.json");
  const input = fixture<{ change: ProducerChangeInput; bundle: ProducerBundleInput }>("invalid.json");

  const change = sdk.produceChangeEnvelope(input.change);
  assert.equal(change.envelope, undefined);
  assert.equal(change.canonical, undefined);
  assert.deepEqual(problems(change), expected.invalidChange.problems);
  for (const problem of change.problems) assert.ok(problem.message.length > 0, "a problem says what to write instead");

  const bundle = sdk.produceKnowledgeBundle(input.bundle);
  assert.equal(bundle.bundle, undefined);
  assert.equal(bundle.manifest, undefined);
  assert.deepEqual(problems(bundle), expected.invalidBundle.problems);

  const dir = mkdtempSync(join(tmpdir(), "producer-sdk-refused-"));
  try {
    assert.deepEqual(problems(await sdk.writeKnowledgeBundle(dir, input.bundle)), expected.invalidBundle.problems);
    assert.deepEqual(files(dir), [], "a refused bundle writes no file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
