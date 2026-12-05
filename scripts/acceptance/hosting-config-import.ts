import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HostingConfigImportResult } from "../../src/contracts/hosting-config.ts";
import type { CaseContext } from "./cases.ts";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/verified-change/hosting-config-import", import.meta.url));

function writeMinimalTheme(root: string): string {
  const themeDir = join(root, "theme");
  mkdirSync(join(themeDir, "src"), { recursive: true });
  mkdirSync(join(themeDir, "layouts"), { recursive: true });
  writeFileSync(join(themeDir, "src/index.ts"), 'export const theme = { name: "acceptance", folders: ["layouts"] };\n');
  writeFileSync(join(themeDir, "layouts/doc.ts"), 'export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n');
  return themeDir;
}

export function acceptHostingConfigImport({ dir, mizzen }: CaseContext): string {
  cpSync(FIXTURE, dir, { recursive: true });
  const themeDir = writeMinimalTheme(dir);

  const invoke = (args: readonly string[], expectedStatus = 0): HostingConfigImportResult => {
    const result = mizzen(["import", "hosting", ...args], dir);
    assert.equal(result.status, expectedStatus, result.stderr || result.stdout);
    return JSON.parse(result.stdout) as HostingConfigImportResult;
  };

  // Netlify: preview + write mizzen.yml + build offline
  const netlifyPreview = invoke(["netlify.toml", "--base", "/docs"]);
  assert.equal(netlifyPreview.format, 1);
  assert.equal(netlifyPreview.provider, "netlify");
  assert.equal(netlifyPreview.config.source, "docs");
  assert.equal(netlifyPreview.config.base, "/docs");
  assert.deepEqual(netlifyPreview.config.redirects, { "/docs/old": "/docs/guide/" });
  assert.ok(netlifyPreview.semanticDifferences.some((d) => d.field === "build.base"));
  assert.ok(netlifyPreview.semanticDifferences.some((d) => d.field === "headers"));
  assert.ok(netlifyPreview.semanticDifferences.some((d) => d.field === "redirects.status"));
  assert.ok(netlifyPreview.semanticDifferences.some((d) => d.field === "redirects.force"));

  const netlifyWrite = invoke(["netlify.toml", "--base", "/docs", "--out", "site/mizzen.yml"]);
  assert.deepEqual(netlifyWrite, netlifyPreview);
  assert.ok(existsSync(join(dir, "site/mizzen.yml")));

  const netlifyBuild = mizzen(["build", "site", "--out", "out-netlify", "--theme", themeDir], dir);
  assert.equal(netlifyBuild.status, 0, netlifyBuild.stderr || netlifyBuild.stdout);
  assert.ok(existsSync(join(dir, "out-netlify/guide/index.html")));
  assert.ok(existsSync(join(dir, "out-netlify/old/index.html")));
  assert.match(readFileSync(join(dir, "out-netlify/old/index.html"), "utf8"), /\/docs\/guide\//);

  // Vercel: preview + write mizzen.yml + build offline
  cpSync(join(dir, "site/docs"), join(dir, "site-vercel"), { recursive: true });
  const vercelPreview = invoke(["vercel.json", "--base", "/docs"]);
  assert.equal(vercelPreview.provider, "vercel");
  assert.deepEqual(vercelPreview.config.redirects, { "/docs/legacy": "/docs/guide/" });
  assert.ok(vercelPreview.semanticDifferences.some((d) => d.field === "buildCommand"));
  assert.ok(vercelPreview.semanticDifferences.some((d) => d.field === "outputDirectory"));
  assert.ok(vercelPreview.semanticDifferences.some((d) => d.field === "cleanUrls"));
  assert.ok(vercelPreview.semanticDifferences.some((d) => d.field === "headers"));

  invoke(["vercel.json", "--base", "/docs", "--out", "site-vercel/mizzen.yml"]);
  const vercelBuild = mizzen(["build", "site-vercel", "--out", "out-vercel", "--theme", themeDir], dir);
  assert.equal(vercelBuild.status, 0, vercelBuild.stderr || vercelBuild.stdout);
  assert.ok(existsSync(join(dir, "out-vercel/legacy/index.html")));

  // Unsupported settings/rules block --out and report positioned errors
  const badNetlify = invoke(["netlify-unsupported.toml", "--from", "netlify", "--out", "blocked-netlify.yml"], 1);
  assert.equal(existsSync(join(dir, "blocked-netlify.yml")), false);
  assert.deepEqual(
    badNetlify.diagnostics.filter((d) => d.severity === "error").map((d) => [d.id, d.pos?.line]),
    [
      ["hosting-config.shadowed-rule", 9],
      ["hosting-config.unsupported-rule", 14],
      ["hosting-config.unsupported-setting", 19],
    ],
  );

  const badVercel = invoke(["vercel-unsupported.json", "--from", "vercel", "--out", "blocked-vercel.yml"], 1);
  assert.equal(existsSync(join(dir, "blocked-vercel.yml")), false);
  assert.deepEqual(
    badVercel.diagnostics.filter((d) => d.severity === "error").map((d) => [d.id, d.pos?.line]),
    [
      ["hosting-config.unsupported-setting", 2],
      ["hosting-config.unsupported-rule", 6],
    ],
  );

  return `Netlify (${netlifyPreview.semanticDifferences.length} semantic differences) and Vercel (${vercelPreview.semanticDifferences.length} semantic differences) translated and built offline; 5 positioned unsupported findings`;
}
