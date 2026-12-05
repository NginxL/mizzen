import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { version } from "../src/index.ts";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const DIST = join(PACKAGE, "dist");
const TSC = join(PACKAGE, "node_modules", "typescript", "bin", "tsc");
const SOURCE = new Set([".ts", ".js", ".mjs"]);
const SPECIFIER = /\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g;

interface Manifest {
  readonly version: string;
  readonly files: readonly string[];
  readonly exports: Readonly<Record<string, string | { readonly types: string; readonly default: string }>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

const manifest = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")) as Manifest;

/** Builds the package the way `npm pack` does, so every test here reads the artifact a consumer installs. */
before(() => {
  rmSync(DIST, { recursive: true, force: true });
  execFileSync(process.execPath, [TSC, "-p", join(PACKAGE, "tsconfig.build.json")], { cwd: PACKAGE, stdio: "pipe" });
});

/** Imports a package entry point by name, so Node resolves it through package.json "exports". */
function importEntry(specifier: string): Promise<Record<string, unknown>> {
  return import(specifier);
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (SOURCE.has(extname(entry.name))) out.push(path);
  }
  return out;
}

test("the packed entry points export version and the contracts, and nothing else", async () => {
  const entry = await importEntry("@velella/mizzen");
  assert.deepEqual(Object.keys(entry), ["version"]);
  assert.equal(entry.version, manifest.version);

  const contracts = await importEntry("@velella/mizzen/contracts");
  assert.deepEqual(Object.keys(contracts).sort(), [
    "AGENT_HANDOFF_VERSION",
    "ASTRO_COLLECTIONS_VERSION",
    "CHANGE_ATTESTATION_VERSION",
    "CHANGE_CONFORMANCE_VERSION",
    "CHANGE_IMPACT_STORY_VERSION",
    "CHANGE_PROOF_CARD_VERSION",
    "CITATION_QUALITY_VERSION",
    "CLAIM_COVERAGE_VERSION",
    "CONSUMER_SDK_VERSION",
    "DECISION_PROVENANCE_VERSION",
    "DOCSIFY_IMPORT_VERSION",
    "EVIDENCE_REPORT_INTEROP_VERSION",
    "EVIDENCE_VOCABULARY_VERSION",
    "EXTENSION_MANIFEST_VERSION",
    "GATEWAY_SESSION_VERSION",
    "HOSTING_CONFIG_IMPORT_VERSION",
    "HUGO_IMPORT_VERSION",
    "JUPYTER_IMPORT_VERSION",
    "MIGRATION_PROOF_CARD_VERSION",
    "NEXTRA_IMPORT_VERSION",
    "ORGANIZATION_TRUST_MAP_VERSION",
    "PLAYGROUND_CONTRACT_VERSION",
    "POLICY_DECISION_VERSION",
    "PRODUCER_SDK_VERSION",
    "PROOF_EXPLAINER_VERSION",
    "READTHEDOCS_CONFIG_VERSION",
    "RELEASE_EVIDENCE_PACK_VERSION",
    "REPRODUCIBILITY_COMPARISON_VERSION",
    "SANDBOX_PROFILE_VERSION",
    "SOURCE_TOUR_VERSION",
    "STABILITY_CONTRACT_VERSION",
    "THEME_CONTRACT_MAJOR",
    "THEME_CONTRACT_MINOR",
    "TOOL_CONTRACT_VERSION",
    "TRANSLATION_REVIEW_VERSION",
    "UNKNOWN_EVIDENCE_MAP_VERSION",
    "VERIFICATION_TIMELINE_VERSION",
    "VERIFIED_DIFF_SHARE_VERSION",
    "VERSION_ARCHIVE_MIGRATION_VERSION",
  ]);
  assertVersionExports(contracts);

  const root = readFileSync(join(DIST, "index.js"), "utf8");
  assert.doesNotMatch(root, /\b(?:from|import)\s*\(?\s*["']/, "index.js pulls no internal module into the API");
  const entryText = readFileSync(join(DIST, "contracts", "index.js"), "utf8");
  const imports = [...entryText.matchAll(SPECIFIER)].map((match) => match[1]);
  assert.deepEqual(imports, ["./version.js"], "the contracts entry loads only the version module");
});

const VERSION_NAME = /_(?:VERSION|MAJOR|MINOR)$/;

/** Every runtime export of the contracts entry is an integer constant named `*_VERSION`, `*_MAJOR`, or `*_MINOR`. */
function assertVersionExports(entry: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(entry)) {
    assert.match(name, VERSION_NAME, `${name} is named like a version constant`);
    assert.ok(Number.isInteger(value), `${name} is an integer constant`);
  }
}

test("the version export check rejects a non-integer or oddly named export", () => {
  assert.doesNotThrow(() => assertVersionExports({ THEME_CONTRACT_MAJOR: 1, TOOL_CONTRACT_VERSION: 2 }));
  assert.throws(() => assertVersionExports({ THEME_CONTRACT_MAJOR: 1.5 }));
  assert.throws(() => assertVersionExports({ THEME_CONTRACT_MAJOR: "1" }));
  assert.throws(() => assertVersionExports({ helper: 1 }));
});

test("a consumer typechecks against the built entry points", () => {
  const consumer = join(PACKAGE, ".contracts-consumer.ts");
  writeFileSync(
    consumer,
    `import { version } from "@velella/mizzen";
import { THEME_CONTRACT_MAJOR, THEME_CONTRACT_MINOR } from "@velella/mizzen/contracts";
import type {
  AnalyticsConfig, ApiConfig, CalendarConfig, CalendarLink, ChangeEvent, Chrome, Collection, CollectionSnapshot,
  Component, DataRecord, DatesConfig, Diagnostic, Head, Layout, ListProps, NetworkConfig, Output, Page, PageRecord,
  PageStale, Plugin, RecordPos, RecordProps, ScriptTag, Site, SiteConfig, SiteNetwork, SnapshotConfig, SocialConfig,
  SourceIdentity, SourceIdentityInput, SourcePos, StaleConfig,
} from "@velella/mizzen/contracts";

export const engine: string = version;
export const theme: [number, number] = [THEME_CONTRACT_MAJOR, THEME_CONTRACT_MINOR];
export type Resolve = (input: SourceIdentityInput) => readonly SourceIdentity[];
export type Surface = [SourcePos, Diagnostic, SiteConfig, Page, Site, Output, Plugin, Layout, Chrome, Component];
export type Data = [Collection, DataRecord, RecordPos, PageRecord, RecordProps, ListProps];
export type Publishing = [ApiConfig, CalendarConfig, CalendarLink, ChangeEvent, CollectionSnapshot, DatesConfig,
  SnapshotConfig, SocialConfig, StaleConfig, PageStale, AnalyticsConfig, NetworkConfig, SiteNetwork, ScriptTag,
  Head["scripts"]];
`,
  );
  try {
    execFileSync(
      process.execPath,
      [
        TSC, "--ignoreConfig", "--noEmit", "--strict", "--target", "esnext", "--module", "nodenext",
        "--moduleResolution", "nodenext", "--skipLibCheck", "--types", "node", consumer,
      ],
      { cwd: PACKAGE, stdio: "pipe" },
    );
  } finally {
    rmSync(consumer, { force: true });
  }
});

test("package.json exposes only the public entries and the manifest, all built", () => {
  assert.deepEqual(Object.keys(manifest.exports).sort(), [".", "./contracts", "./hosting-config", "./package.json", "./redirect-formats", "./reports", "./version-archive"]);
  assert.ok(manifest.files.includes("dist"), "dist is packed");
  for (const [subpath, target] of Object.entries(manifest.exports)) {
    if (subpath === "./package.json") {
      assert.equal(target, "./package.json");
      continue;
    }
    assert.equal(typeof target, "object", `${subpath} names its types and module`);
    const { types, default: module } = target as { types: string; default: string };
    assert.match(types, /^\.\/dist\/.+\.d\.ts$/, `${subpath} types come from dist`);
    assert.match(module, /^\.\/dist\/.+\.js$/, `${subpath} runtime comes from dist`);
    assert.ok(existsSync(join(PACKAGE, types)), `${types} exists after a build`);
    assert.ok(existsSync(join(PACKAGE, module)), `${module} exists after a build`);
  }
});

test("source, package, and lockfile identify the same engine version", () => {
  const lock = JSON.parse(readFileSync(join(PACKAGE, "package-lock.json"), "utf8"));
  assert.equal(version, manifest.version);
  assert.equal(lock.version, version);
  assert.equal(lock.packages[""].version, version);
});

test("the tarball lists every schema, including the 0.2.0 schemas and every docs reference", () => {
  const [packed] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json"], {
    cwd: PACKAGE,
    encoding: "utf8",
    shell: process.platform === "win32",
    maxBuffer: 4 * 1024 * 1024,
  })) as { files: { path: string }[] }[];
  assert.ok(packed, "npm pack returned a file list");
  const paths = new Set(packed.files.map((file) => file.path));
  const legacy = [
    "config", "context-pack", "context-request", "diagnostics", "drift", "edit-audit",
    "front-matter", "manifest", "review-coverage", "sourcemap", "trust",
  ];
  for (const name of legacy) assert.ok(paths.has(`schema/${name}.schema.json`), `0.2.0 schema: ${name}`);
  for (const name of readdirSync(join(PACKAGE, "schema"))) {
    if (name.endsWith(".json")) assert.ok(paths.has(`schema/${name}`), `unpacked schema: ${name}`);
  }
  const site = join(PACKAGE, "site");
  for (const path of readdirSync(site, { recursive: true }) as string[]) {
    if (!path.endsWith(".md")) continue;
    for (const [reference] of readFileSync(join(site, path), "utf8").matchAll(/\bschema\/[\w.-]+\.json\b/g)) {
      assert.ok(paths.has(reference), `${path} references an unpacked schema: ${reference}`);
    }
  }
});

test("the packed package imports no theme and declares no theme dependency", () => {
  const bad: string[] = [];
  for (const file of walk(DIST)) {
    for (const match of readFileSync(file, "utf8").matchAll(SPECIFIER)) {
      const specifier = match[1] ?? "";
      if (/(^|\/)lateen(\/|$)/i.test(specifier)) bad.push(`${file.slice(PACKAGE.length)}: ${specifier}`);
    }
  }
  assert.deepEqual(bad, []);
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      assert.doesNotMatch(name, /lateen|theme/i, `package.json ${field} names no theme`);
    }
  }
});
