import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { acceptHostingConfigImport } from "../../scripts/acceptance/hosting-config-import.ts";
import { previewHostingConfig } from "../../src/import/hosting-config.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

test("acc-030-hosting-config-import: the installed entry points translate Netlify and Vercel configs and build offline", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-hosting-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const installed = join(dir, "node_modules", "@velella", "mizzen");
  mkdirSync(join(installed, "bin"), { recursive: true });
  execFileSync(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json", "--outDir", join(installed, "dist")], { cwd: ROOT });
  copyFileSync(join(ROOT, "package.json"), join(installed, "package.json"));
  copyFileSync(join(ROOT, "bin/mizzen.js"), join(installed, "bin/mizzen.js"));
  symlinkSync(join(ROOT, "node_modules"), join(installed, "node_modules"), "junction");
  symlinkSync(join(ROOT, "schema"), join(installed, "schema"), "junction");

  const detail = acceptHostingConfigImport({
    dir,
    mizzen: (args, cwd) => {
      const result = spawnSync(process.execPath, [join(installed, "bin/mizzen.js"), ...args], { cwd, encoding: "utf8" });
      return { status: result.status ?? 2, stdout: result.stdout, stderr: result.stderr };
    },
  });
  assert.match(detail, /Netlify.*Vercel.*built offline.*5 positioned unsupported findings/);

  const consumer = join(dir, "consumer.mjs");
  writeFileSync(
    consumer,
    `import { previewHostingConfig } from '@velella/mizzen/hosting-config';
import { HOSTING_CONFIG_IMPORT_VERSION } from '@velella/mizzen/contracts';
const report = previewHostingConfig({
  from: 'netlify',
  file: 'netlify.toml',
  text: '[build]\\nbase = "docs"\\n[[redirects]]\\nfrom = "/z"\\nto = "/a"\\n[[redirects]]\\nfrom = "/a"\\nto = "/b"\\n',
});
process.stdout.write(JSON.stringify({ version: HOSTING_CONFIG_IMPORT_VERSION, contents: report.output.contents }));\n`,
  );
  const out = JSON.parse(execFileSync(process.execPath, [consumer], { encoding: "utf8" })) as { version: number; contents: string };
  assert.equal(out.version, 1);
  assert.equal(out.contents, "source: docs\nredirects:\n  /a: /b\n  /z: /a\n");
});

test("deterministic ordering and malformed TOML/JSON/base reporting", () => {
  const badToml = previewHostingConfig({ from: "netlify", file: "netlify.toml", text: "[[redirects]\nfrom = '/a'\n" });
  assert.equal(badToml.diagnostics[0]?.id, "hosting-config.invalid-toml");
  assert.equal(badToml.diagnostics[0]?.pos?.line, 1);

  const badJson = previewHostingConfig({ from: "vercel", file: "vercel.json", text: '{"redirects": [' });
  assert.equal(badJson.diagnostics[0]?.id, "hosting-config.invalid-json");

  const badBase = previewHostingConfig({ from: "vercel", file: "vercel.json", text: "{}", base: "/docs/" });
  assert.equal(badBase.diagnostics[0]?.id, "hosting-config.invalid-base");

  const queryRedirect = previewHostingConfig({
    from: "vercel",
    file: "vercel.json",
    text: '{"trailingSlash": false, "redirects": [{"source": "/a", "destination": "/b?x=1", "statusCode": 302}]}',
  });
  assert.ok(queryRedirect.semanticDifferences.some((d) => d.field === "trailingSlash"));
  assert.ok(queryRedirect.semanticDifferences.some((d) => d.field === "redirects.query"));
  assert.ok(queryRedirect.semanticDifferences.some((d) => d.field === "redirects.status"));
  assert.deepEqual(queryRedirect.config.redirects, { "/a": "/b?x=1" });
});
