import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { VersionArchiveResult } from "../../src/contracts/version-archive.ts";
import type { CaseContext } from "./cases.ts";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/verified-change/version-archive-migration", import.meta.url));

export function acceptVersionArchiveMigration({ dir, mizzen }: CaseContext): string {
  cpSync(FIXTURE, dir, { recursive: true });

  const preview = mizzen(["import", "version-archive", "site", "--missing-equivalent", "/docs/"], dir);
  assert.equal(preview.status, 0, preview.stderr || preview.stdout);
  const result = JSON.parse(preview.stdout) as VersionArchiveResult;

  assert.equal(result.format, 1);
  assert.equal(result.defaultVersion, "v2.0");
  assert.equal(result.missingEquivalentUrl, "/docs/");

  const v1Install = result.routes.find((r) => r.version === "v1.0" && r.path === "guide/install.md");
  assert.ok(v1Install);
  assert.equal(v1Install.state, "old");
  assert.equal(v1Install.url, "/docs/v1.0/guide/install/");
  assert.equal(v1Install.canonicalUrl, "/docs/v1.0/guide/install/");
  assert.equal(v1Install.banner, "unmaintained");
  assert.equal(v1Install.equivalentStatus, "matched");
  assert.equal(v1Install.equivalentUrl, "/docs/guide/install/");

  const v1Legacy = result.routes.find((r) => r.version === "v1.0" && r.path === "guide/legacy-auth.md");
  assert.ok(v1Legacy);
  assert.equal(v1Legacy.state, "old");
  assert.equal(v1Legacy.url, "/docs/v1.0/guide/legacy-auth/");
  assert.equal(v1Legacy.canonicalUrl, "/docs/v1.0/guide/legacy-auth/");
  assert.equal(v1Legacy.banner, "unmaintained");
  assert.equal(v1Legacy.equivalentStatus, "missing");
  assert.equal(v1Legacy.equivalentUrl, "/docs/");

  const v2Install = result.routes.find((r) => r.version === "v2.0" && r.path === "guide/install.md");
  assert.ok(v2Install);
  assert.equal(v2Install.state, "default");
  assert.equal(v2Install.url, "/docs/v2.0/guide/install/");
  assert.equal(v2Install.canonicalUrl, "/docs/guide/install/");
  assert.equal(v2Install.banner, "none");

  const currentInstall = result.routes.find((r) => r.version === null && r.path === "guide/install.md");
  assert.ok(currentInstall);
  assert.equal(currentInstall.state, "current");
  assert.equal(currentInstall.banner, "unreleased");

  const written = mizzen(["import", "version-archive", "site", "--missing-equivalent", "/docs/", "--out", "out-site"], dir);
  assert.equal(written.status, 0, written.stderr || written.stdout);
  assert.equal(written.stdout, preview.stdout);
  assert.equal(readFileSync(join(dir, "out-site/_data/versions.yml"), "utf8"), result.versionsYml.contents);
  assert.equal(readFileSync(join(dir, "out-site/_data/version-archives.json"), "utf8"), result.archiveManifest.contents);

  const invalid = mizzen(["import", "version-archive", "invalid", "--missing-equivalent", "/docs/", "--out", "blocked-site"], dir);
  assert.equal(invalid.status, 1);
  assert.equal(existsSync(join(dir, "blocked-site")), false);
  const invalidResult = JSON.parse(invalid.stdout) as VersionArchiveResult;
  assert.equal(invalidResult.diagnostics[0]?.id, "version-archive.invalid-versions");

  return "v1.0 archived pages keep /docs/v1.0/ URLs; legacy-auth.md links to /docs/ fallback; invalid versions.json blocked";
}
