import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseScope, validateScope } from "../../scripts/acceptance.ts";
import { CASES } from "../../scripts/acceptance/cases.ts";
import { acceptVersionArchiveMigration } from "../../scripts/acceptance/version-archive-migration.ts";
import { previewVersionArchive } from "../../src/versions/archive.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CASE_ID = "acc-030-version-archive-migration";

test("acc-030-version-archive-migration is registered in release scope", () => {
  const { scope } = parseScope(readFileSync(join(ROOT, "release/scope.json"), "utf8"));
  assert.ok(scope);
  const ids = CASES.map((entry) => entry.id);
  const changelog = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
  assert.ok(ids.includes(CASE_ID));
  assert.ok(scope.features.some((feature) => feature.case === CASE_ID && feature.status === "shipped"));
  assert.ok(
    validateScope(scope, ids.filter((id) => id !== CASE_ID), changelog).some((problem) =>
      problem.includes(`unknown case ${CASE_ID}`),
    ),
  );
  const unrun = { ...scope, features: scope.features.filter((feature) => feature.case !== CASE_ID) };
  assert.ok(validateScope(unrun, ids, changelog).includes(`case ${CASE_ID}: no shipped feature runs it`));
});

test("acc-030-version-archive-migration: installed package entry points and CLI migrate version archives", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-version-archive-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const installed = join(dir, "node_modules", "@velella", "mizzen");
  mkdirSync(join(installed, "bin"), { recursive: true });
  execFileSync(
    process.execPath,
    [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json", "--outDir", join(installed, "dist")],
    { cwd: ROOT },
  );
  copyFileSync(join(ROOT, "package.json"), join(installed, "package.json"));
  copyFileSync(join(ROOT, "bin/mizzen.js"), join(installed, "bin/mizzen.js"));
  symlinkSync(join(ROOT, "node_modules"), join(installed, "node_modules"), "junction");
  symlinkSync(join(ROOT, "schema"), join(installed, "schema"), "junction");

  const detail = acceptVersionArchiveMigration({
    dir,
    mizzen: (args, cwd) => {
      const result = spawnSync(process.execPath, [join(installed, "bin/mizzen.js"), ...args], { cwd, encoding: "utf8" });
      return { status: result.status ?? 2, stdout: result.stdout, stderr: result.stderr };
    },
  });
  assert.match(detail, /v1\.0 archived pages keep \/docs\/v1\.0\/ URLs/);

  const consumer = join(dir, "consumer.mjs");
  writeFileSync(
    consumer,
    `import { previewVersionArchive } from '@velella/mizzen/version-archive';
import { VERSION_ARCHIVE_MIGRATION_VERSION } from '@velella/mizzen/contracts';
const result = previewVersionArchive({
  versionsText: '["2.0", "1.0"]',
  missingEquivalentUrl: '/docs/',
  routeBasePath: 'docs',
  pages: [
    { file: 'versioned_docs/version-2.0/guide/install.md' },
    { file: 'versioned_docs/version-1.0/guide/install.md' },
    { file: 'versioned_docs/version-1.0/guide/only-v1.md' },
  ],
});
process.stdout.write(JSON.stringify({
  version: VERSION_ARCHIVE_MIGRATION_VERSION,
  onlyV1: result.routes.find((r) => r.path === 'guide/only-v1.md'),
}));\n`,
  );
  const out = JSON.parse(execFileSync(process.execPath, [consumer], { encoding: "utf8" })) as {
    version: number;
    onlyV1: { url: string; equivalentStatus: string; equivalentUrl: string; banner: string };
  };
  assert.equal(out.version, 1);
  assert.equal(out.onlyV1.url, "/docs/v1.0/guide/only-v1/");
  assert.equal(out.onlyV1.equivalentStatus, "missing");
  assert.equal(out.onlyV1.equivalentUrl, "/docs/");
  assert.equal(out.onlyV1.banner, "unmaintained");
});

test("deterministic ordering, renames, and positioned error diagnostics", () => {
  const first = previewVersionArchive({
    versionsText: '["2.0", "1.0"]',
    missingEquivalentUrl: "/docs/",
    routeBasePath: "docs",
    renames: [{ from: "old-name.md", to: "new-name.md", version: "v1.0" }],
    pages: [
      { file: "versioned_docs/version-1.0/old-name.md" },
      { file: "versioned_docs/version-2.0/new-name.md" },
      { file: "outside/stray.md" },
    ],
    extraFiles: [{ file: "versioned_sidebars/version-1.0-sidebars.js" }],
  });
  const second = previewVersionArchive({
    versionsText: '["2.0", "1.0"]',
    missingEquivalentUrl: "/docs/",
    routeBasePath: "docs",
    renames: [{ from: "old-name.md", to: "new-name.md", version: "v1.0" }],
    pages: [
      { file: "versioned_docs/version-2.0/new-name.md" },
      { file: "versioned_docs/version-1.0/old-name.md" },
      { file: "outside/stray.md" },
    ],
    extraFiles: [{ file: "versioned_sidebars/version-1.0-sidebars.js" }],
  });
  assert.deepEqual(first, second);
  const renamed = first.routes.find((r) => r.version === "v1.0");
  assert.equal(renamed?.equivalentStatus, "matched");
  assert.equal(renamed?.equivalentUrl, "/docs/new-name/");
  assert.equal(first.accuracy.counts.files.approximate, 2);
  assert.equal(first.accuracy.files.filter((f) => f.destination === undefined).length, 2);

  const badBanner = previewVersionArchive({
    versionsText: '["1.0"]',
    configFile: "docusaurus.config.js",
    configText: 'module.exports = { versions: {\n  "1.0": { banner: "bogus" }\n}};\n',
    missingEquivalentUrl: "/",
    pages: [{ file: "versioned_docs/version-1.0/index.md" }],
  });
  assert.equal(badBanner.diagnostics[0]?.id, "version-archive.unsupported-banner");
  assert.equal(badBanner.diagnostics[0]?.pos?.line, 2);

  const badBase = previewVersionArchive({
    base: "/docs/",
    missingEquivalentUrl: "relative-no-slash",
    defaultVersion: "v9.0",
    pages: [],
  });
  const ids = badBase.diagnostics.map((d) => d.id);
  assert.ok(ids.includes("version-archive.invalid-base"));
  assert.ok(ids.includes("version-archive.invalid-destination"));
  assert.ok(ids.includes("version-archive.default-missing"));
});
