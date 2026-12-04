/**
 * Local extension discovery and preflight (#1623): a manifest is data, so a valid entry is reported ready after its
 * bytes match the declared digest, while an excess permission, a mismatched digest, a traversal or absolute entry, an
 * unreadable path, and a malformed manifest are all refused before anything runs.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionDiscovery, ExtensionGrant } from "../src/contracts/plugin.ts";
import { discoverExtensions, EXTENSION_MANIFEST_FILE } from "../src/plugins/extensions.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/extension-manifest", import.meta.url));
const GRANT = JSON.parse(readFileSync(join(FIXTURE, "grant.json"), "utf8")) as ExtensionGrant;
const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as ExtensionDiscovery & {
  readonly paths: readonly string[];
};

let temporary: string | undefined;

after(() => {
  if (temporary !== undefined) rmSync(temporary, { recursive: true, force: true });
});

/** A temporary site root with the given relative files. */
function site(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "extension-manifest-"));
  temporary = root;
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  return root;
}

/** The SHA-256 of a fixture entry file, as the manifest declares it. */
function digest(path: string): string {
  return createHash("sha256").update(readFileSync(join(FIXTURE, path))).digest("hex");
}

/** One manifest with the valid base fields and the given overrides. */
function manifest(overrides: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({
    version: 1,
    name: "sample",
    entry: "index.mjs",
    capabilities: ["markdown"],
    permissions: ["read"],
    integrity: { algorithm: "sha256", digest: digest("extensions/valid/index.mjs") },
    ...overrides,
  });
}

const ENTRY = 'export const name = "sample-extension";\nexport function markdown(source) {\n  return source;\n}\n';

test("a valid fixture is discovered ready with capabilities and permissions in contract order", async () => {
  const result = await discoverExtensions({ root: FIXTURE, paths: ["extensions/valid"], grant: GRANT });
  assert.equal(result.status, "ready");
  assert.deepEqual(result.problems, []);
  assert.equal(result.extensions.length, 1);
  const extension = result.extensions[0];
  assert.ok(extension);
  assert.equal(extension.status, "ready");
  assert.equal(extension.name, "sample-extension");
  assert.deepEqual(extension.capabilities, ["markdown"]);
  assert.deepEqual(extension.permissions, ["read"]);
});

test("the checked-in expected result is the exact discovery output, whatever order the paths were listed in", async () => {
  const { paths, ...expected } = EXPECTED;
  const first = await discoverExtensions({ root: FIXTURE, paths, grant: GRANT });
  assert.deepEqual(first, expected);
  const reversed = await discoverExtensions({ root: FIXTURE, paths: [...paths].reverse(), grant: GRANT });
  assert.deepEqual(reversed, first);
  const repeated = await discoverExtensions({ root: FIXTURE, paths: [...paths, ...paths], grant: GRANT });
  assert.deepEqual(repeated, first);
  assert.equal(first.status, "refused");
});

test("an excess permission and a mismatched digest are refused with located codes", async () => {
  const result = await discoverExtensions({
    root: FIXTURE,
    paths: ["extensions/excess", "extensions/mismatch"],
    grant: GRANT,
  });
  const byName = new Map(result.extensions.map((entry) => [entry.name, entry]));
  assert.deepEqual(byName.get("excess-extension")?.problems, [
    {
      path: "/permissions/1",
      code: "extension.permission",
      message: "The extension requests `execute`, which the configured grant does not allow.",
    },
  ]);
  assert.deepEqual(byName.get("mismatch-extension")?.problems, [
    {
      path: "/integrity/digest",
      code: "extension.integrity-mismatch",
      message: "The entry file does not match the manifest's SHA-256 digest.",
    },
  ]);
});

test("path traversal, an absolute entry, an unsafe configured path, and a missing manifest are refused", async () => {
  const result = await discoverExtensions({
    root: FIXTURE,
    paths: ["extensions/traversal", "extensions/absolute", "../outside", "/tmp/outside", "extensions/missing"],
    grant: GRANT,
  });
  assert.deepEqual(result.problems.map((entry) => entry.code), ["extension.path", "extension.path", "extension.missing"]);
  assert.equal(result.extensions.find((entry) => entry.name === "traversal-extension")?.entry, "../outside.mjs");
  assert.equal(result.extensions.find((entry) => entry.name === "absolute-extension")?.entry, "/tmp/extension.mjs");
  for (const entry of result.extensions) assert.equal(entry.problems[0]?.code, "extension.entry", entry.name);
});

test("a malformed manifest is refused in document order without throwing", async () => {
  const root = site({
    "extensions/unknown/mizzen.extension.json": manifest({ extra: true }),
    "extensions/version/mizzen.extension.json": manifest({ version: 2 }),
    "extensions/name/mizzen.extension.json": manifest({ name: "" }),
    "extensions/entry/mizzen.extension.json": manifest({ entry: 7 }),
    "extensions/capabilities/mizzen.extension.json": manifest({ capabilities: "markdown" }),
    "extensions/unsupported/mizzen.extension.json": manifest({ capabilities: ["markdown", "render"] }),
    "extensions/duplicate/mizzen.extension.json": manifest({ capabilities: ["markdown", "markdown"] }),
    "extensions/permissions/mizzen.extension.json": manifest({ permissions: ["admin"] }),
    "extensions/integrity/mizzen.extension.json": manifest({ integrity: "sha256" }),
    "extensions/algorithm/mizzen.extension.json": manifest({ integrity: { algorithm: "md5", digest: "a".repeat(32) } }),
    "extensions/digest/mizzen.extension.json": manifest({ integrity: { algorithm: "sha256", digest: "A".repeat(64) } }),
    "extensions/integrity-unknown/mizzen.extension.json": manifest({
      integrity: { algorithm: "sha256", digest: digest("extensions/valid/index.mjs"), extra: 1 },
    }),
    "extensions/read/mizzen.extension.json": manifest({ entry: "missing.mjs" }),
    "extensions/invalid/mizzen.extension.json": "{",
    "extensions/not-object/mizzen.extension.json": "[]",
  });
  const paths = [
    "extensions/unknown",
    "extensions/version",
    "extensions/name",
    "extensions/entry",
    "extensions/capabilities",
    "extensions/unsupported",
    "extensions/duplicate",
    "extensions/permissions",
    "extensions/integrity",
    "extensions/algorithm",
    "extensions/digest",
    "extensions/integrity-unknown",
    "extensions/read",
    "extensions/invalid",
    "extensions/not-object",
  ];
  const result = await discoverExtensions({ root, paths, grant: GRANT });
  const codes = new Map(result.extensions.map((entry) => [entry.path.split("/")[1], entry.problems[0]]));
  assert.deepEqual(codes.get("unknown"), {
    path: "/extra",
    code: "extension.unknown-key",
    message: "Unknown field `extra`; remove it or use a field the extension manifest names.",
  });
  assert.equal(codes.get("version")?.code, "extension.version");
  assert.equal(codes.get("name")?.code, "extension.name");
  assert.equal(codes.get("entry")?.code, "extension.entry");
  assert.equal(codes.get("capabilities")?.code, "extension.capabilities");
  assert.equal(codes.get("unsupported")?.code, "extension.unsupported");
  assert.equal(codes.get("duplicate")?.code, "extension.duplicate");
  assert.equal(codes.get("permissions")?.code, "extension.unsupported");
  assert.equal(codes.get("integrity")?.code, "extension.integrity");
  assert.equal(codes.get("algorithm")?.code, "extension.integrity");
  assert.equal(codes.get("digest")?.code, "extension.integrity");
  assert.equal(codes.get("integrity-unknown")?.code, "extension.unknown-key");
  assert.deepEqual(codes.get("read"), {
    path: "/entry",
    code: "extension.read",
    message: "The entry file `missing.mjs` cannot be read.",
  });
  assert.equal(codes.get("invalid")?.code, "extension.invalid");
  assert.equal(codes.get("not-object")?.code, "extension.invalid");
  for (const entry of result.extensions) {
    assert.equal(entry.version, 1);
    assert.equal(entry.status, "refused");
  }
  assert.equal(result.status, "refused");
});

test("a grant with no permissions refuses every requested permission", async () => {
  const root = site({ [`extensions/sample/${EXTENSION_MANIFEST_FILE}`]: manifest(), "extensions/sample/index.mjs": ENTRY });
  const result = await discoverExtensions({ root, paths: ["extensions/sample"], grant: { version: 1, permissions: [] } });
  assert.equal(result.extensions[0]?.problems[0]?.code, "extension.permission");
});
