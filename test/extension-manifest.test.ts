/**
 * The local extension manifest contract, frozen against the fixture the implementation and the installed case read.
 * Every manifest is data, versioned, and names the entry bytes by SHA-256; the checked-in valid case has a digest that
 * matches its entry, while the mismatch case keeps an older digest on purpose.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  ExtensionDiscovery,
  ExtensionGrant,
  ExtensionManifest,
  ExtensionPreflight,
} from "../src/contracts/plugin.ts";
import { EXTENSION_MANIFEST_VERSION } from "../src/contracts/version.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/extension-manifest", import.meta.url));

interface Expected extends ExtensionDiscovery {
  readonly paths: readonly string[];
}

const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as Expected;
const GRANT = JSON.parse(readFileSync(join(FIXTURE, "grant.json"), "utf8")) as ExtensionGrant;

/** Reads one fixture as decoded JSON. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as T;
}

/** The lowercase SHA-256 of one fixture file. */
function digest(name: string): string {
  return createHash("sha256").update(readFileSync(join(FIXTURE, name))).digest("hex");
}

/** Reads one manifest fixture, requiring the shape the contract names. */
function manifest(path: string): ExtensionManifest {
  return fixture<ExtensionManifest>(`${path}/mizzen.extension.json`);
}

test("the fixture is versioned and the checked-in grant allows only read and write", () => {
  assert.equal(EXTENSION_MANIFEST_VERSION, 1);
  assert.equal(EXPECTED.version, EXTENSION_MANIFEST_VERSION);
  assert.equal(GRANT.version, 1);
  assert.deepEqual(GRANT.permissions, ["read", "write"]);
  assert.ok(EXPECTED.paths.includes("extensions/valid"));
});

test("every expected manifest names a version, entry, capabilities, permissions, and a SHA-256 digest", () => {
  assert.equal(EXPECTED.status, "refused");
  assert.ok(EXPECTED.extensions.length >= 5);
  assert.equal(EXPECTED.extensions.filter((entry: ExtensionPreflight) => entry.status === "ready").length, 1);
  for (const entry of EXPECTED.extensions) {
    const declared = manifest(entry.path.replace(/\/mizzen\.extension\.json$/u, ""));
    assert.equal(declared.version, EXTENSION_MANIFEST_VERSION, entry.name);
    assert.equal(declared.name, entry.name, entry.name);
    assert.equal(declared.entry, entry.entry, entry.name);
    assert.equal(declared.integrity.algorithm, "sha256", entry.name);
    assert.match(declared.integrity.digest, /^[0-9a-f]{64}$/u, entry.name);
    assert.equal(entry.problems.length === 0, entry.status === "ready", entry.name);
  }
  assert.deepEqual(
    EXPECTED.extensions.map((entry) => entry.name),
    [...EXPECTED.extensions.map((entry) => entry.name)].sort(),
  );
});

test("the valid entry matches its digest and the mismatch entry does not", () => {
  const valid = manifest("extensions/valid");
  assert.equal(digest("extensions/valid/index.mjs"), valid.integrity.digest);
  const excess = manifest("extensions/excess");
  assert.equal(digest("extensions/excess/index.mjs"), excess.integrity.digest);
  const mismatch = manifest("extensions/mismatch");
  assert.notEqual(digest("extensions/mismatch/index.mjs"), mismatch.integrity.digest);
});

test("the expected result refuses exactly the excess, mismatched, traversal, absolute, and missing cases", () => {
  const byName = new Map(EXPECTED.extensions.map((entry) => [entry.name, entry]));
  const code = (name: string): string | undefined => byName.get(name)?.problems[0]?.code;
  assert.equal(code("sample-extension"), undefined);
  assert.equal(code("excess-extension"), "extension.permission");
  assert.equal(code("mismatch-extension"), "extension.integrity-mismatch");
  assert.equal(code("traversal-extension"), "extension.entry");
  assert.equal(code("absolute-extension"), "extension.entry");
  assert.deepEqual(EXPECTED.problems.map((problem) => problem.code), ["extension.missing"]);
});
