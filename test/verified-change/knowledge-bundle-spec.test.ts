// acc-030-knowledge-bundle-spec: the compiled package writes the same bundle twice with byte-identical files, an
// independent consumer verifies the manifest and every referenced hash offline, a tampered byte is refused, and an
// executable entry never runs. The package is compiled into a temporary folder, so this exercises what a consumer
// installs, not the test sources.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as BundleModule from "../../src/knowledge/bundle.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/knowledge-bundle-spec/", import.meta.url));

let compiled: string;
let module: typeof BundleModule;

/** Reads one checked-in fixture. */
function fixture(name: string): any {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8"));
}

/** Every file under `dir`, relative and sorted. */
function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "knowledge-bundle-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  module = (await import(pathToFileURL(join(compiled, "dist", "knowledge", "bundle.js")).href)) as typeof BundleModule;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("#1596 the installed package writes one bundle twice and verifies it offline", async () => {
  const one = mkdtempSync(join(tmpdir(), "knowledge-installed-one-"));
  const two = mkdtempSync(join(tmpdir(), "knowledge-installed-two-"));
  try {
    const first = await module.writePortableKnowledgeBundle(one, fixture("valid.json"));
    const second = await module.writePortableKnowledgeBundle(two, fixture("valid.json"));
    assert.deepEqual(first.problems, []);
    assert.deepEqual(second.problems, []);
    assert.ok(first.bundle !== undefined && second.bundle !== undefined);
    assert.equal(first.bundle.id, fixture("expected.json").id);
    assert.equal(module.KNOWLEDGE_BUNDLE_VERSION, 1);

    assert.deepEqual(files(two), files(one), "both writes name the same files");
    for (const file of files(one)) {
      assert.deepEqual(readFileSync(join(two, file)), readFileSync(join(one, file)), `${file} is byte-identical`);
    }

    const manifest = JSON.parse(readFileSync(join(two, "knowledge-bundle.json"), "utf8"));
    const contents = new Map<string, Uint8Array>();
    for (const entry of manifest.entries) contents.set(entry.path, readFileSync(join(two, entry.path)));
    const verified = module.verifyPortableKnowledgeBundle(manifest, contents);
    assert.deepEqual(verified.problems, []);
    assert.equal(verified.bundle?.id, first.bundle.id);

    const tampered = new Map(contents);
    const page = tampered.get("pages/index.html");
    assert.ok(page instanceof Uint8Array);
    const changed = new Uint8Array(page);
    changed[0] = 0x21;
    tampered.set("pages/index.html", changed);
    assert.deepEqual(
      module.verifyPortableKnowledgeBundle(manifest, tampered).problems.map(({ path, code }) => ({ path, code })),
      [{ path: "/entries/3/sha256", code: "knowledge-bundle.content-mismatch" }],
      "one changed byte invalidates the bundle",
    );

    const missing = new Map(contents);
    missing.delete("graph.json");
    assert.deepEqual(
      module.verifyPortableKnowledgeBundle(manifest, missing).problems.map(({ path, code }) => ({ path, code })),
      [{ path: "/entries/2", code: "knowledge-bundle.missing-content" }],
      "a manifest without its data is refused",
    );
  } finally {
    rmSync(one, { recursive: true, force: true });
    rmSync(two, { recursive: true, force: true });
  }
});

test("#1596 an invalid or hostile bundle is refused without executing its content", () => {
  const marker = "__knowledgeBundleInstalledExecuted";
  (globalThis as Record<string, unknown>)[marker] = undefined;
  const refused = module.readPortableKnowledgeBundle(fixture("invalid-executable.json"));
  assert.equal(refused.bundle, undefined);
  assert.deepEqual(
    refused.problems.map(({ path, code }) => ({ path, code })),
    fixture("expected.json").invalidManifests[0].problems,
    "the installed reader names the executable entry and the missing reference",
  );

  const built = module.buildPortableKnowledgeBundle({
    source: fixture("valid.json").source,
    policy: { public: true, audiences: [] },
    graph: { version: 1 },
    evidence: { version: 1 },
    files: [{ path: "notes.js", mediaType: "text/javascript", visibility: "public", content: `globalThis.${marker} = true;` }],
  });
  assert.equal(built.bundle, undefined);
  assert.equal((globalThis as Record<string, unknown>)[marker], undefined, "bundle content was never executed");
});

test("#1596 the installed package ships no executable media type", () => {
  const expected = fixture("expected.json");
  const built = module.buildPortableKnowledgeBundle(fixture("valid.json"));
  assert.ok(built.bundle !== undefined);
  for (const entry of built.bundle.entries) {
    assert.doesNotMatch(entry.mediaType, /(?:java|ecma)script|wasm/u, `${entry.path} is data, not code`);
  }
  assert.ok(expected.entries.length > 0);
});
