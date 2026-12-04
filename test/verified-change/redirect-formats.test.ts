import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { acceptRedirectFormats } from "../../scripts/acceptance/redirect-formats.ts";
import { previewRedirectFormats } from "../../src/import/redirect-formats.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

test("acc-030-redirect-formats: the installed entry points preserve destinations and report manual rules", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-redirect-formats-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const installed = join(dir, "node_modules", "@velella", "mizzen");
  mkdirSync(join(installed, "bin"), { recursive: true });
  execFileSync(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json", "--outDir", join(installed, "dist")], { cwd: ROOT });
  copyFileSync(join(ROOT, "package.json"), join(installed, "package.json"));
  copyFileSync(join(ROOT, "bin/mizzen.js"), join(installed, "bin/mizzen.js"));
  symlinkSync(join(ROOT, "node_modules"), join(installed, "node_modules"), "junction");
  symlinkSync(join(ROOT, "schema"), join(installed, "schema"), "junction");

  const detail = acceptRedirectFormats({ dir, mizzen: (args, cwd) => {
    const result = spawnSync(process.execPath, [join(installed, "bin/mizzen.js"), ...args], { cwd, encoding: "utf8" });
    return { status: result.status ?? 2, stdout: result.stdout, stderr: result.stderr };
  } });
  assert.match(detail, /2 destinations preserved.*9 positioned manual findings/);

  const consumer = join(dir, "consumer.mjs");
  writeFileSync(consumer, `import { previewRedirectFormats } from '@velella/mizzen/redirect-formats';
    const report = previewRedirectFormats({ from: 'cloudflare', to: 'cloudflare', file: '_redirects', text: '/old /new' });
    process.stdout.write(report.output.contents);\n`);
  assert.equal(execFileSync(process.execPath, [consumer], { encoding: "utf8" }), "/old /new 302\n");
});

test("fixed destinations keep their query and fragment, and differing query policies block conversion", () => {
  const input = { from: "cloudflare", file: "_redirects", text: "  /old /new?tag=a%20b&tag=c#top 308\r\n" } as const;
  const own = previewRedirectFormats({ ...input, to: "cloudflare" });
  assert.equal(own.rules[0]?.query, "replace");
  assert.equal(own.rules[0]?.destination, "/new?tag=a%20b&tag=c#top");
  assert.equal(own.output.contents, "/old /new?tag=a%20b&tag=c#top 308\n");
  assert.deepEqual(own.rules[0]?.pos, { file: "_redirects", line: 1, column: 3, endLine: 1, endColumn: 35 });
  const incompatible = previewRedirectFormats({ ...input, to: "vercel" });
  assert.equal(incompatible.diagnostics[0]?.id, "redirect-format.incompatible-rule");

  const vercel = previewRedirectFormats({ from: "vercel", to: "vercel", file: "vercel.json",
    text: '{"redirects":[{"source":"/old","destination":"/new?tag=a%20b&tag=c#top","permanent":false}]}' });
  assert.equal(vercel.rules[0]?.query, "merge");
  assert.equal(vercel.rules[0]?.status, 307);
  assert.equal(vercel.rules[0]?.destination, own.rules[0]?.destination);
});

test("Vercel settings, conditions, and invalid JSON are reported at their source", () => {
  const preview = (text: string) => previewRedirectFormats({ from: "vercel", to: "cloudflare", file: "vercel.json", text });
  const settings = preview('{\n "rewrites": [],\n "redirects": [{"source":"/a","destination":"/b","has":[]}]\n}');
  assert.deepEqual(settings.diagnostics.map(({ id, pos }) => [id, pos?.line, pos?.column]), [
    ["redirect-format.unsupported-setting", 2, 2], ["redirect-format.unsupported-rule", 3, 16],
  ]);
  for (const syntax of ['{"redirects":[],"redirects":[]}', '{"redirects":01}', '{"redirects":"\\q"}', '{"redirects": [']) {
    assert.equal(preview(syntax).diagnostics[0]?.id, "redirect-format.invalid-json");
  }
});

test("redirect preview refuses invalid bases, invalid origins, and oversized Cloudflare rules", () => {
  const input = { from: "cloudflare", to: "cloudflare", file: "_redirects", text: `/old /${"a".repeat(1000)}` } as const;
  assert.equal(previewRedirectFormats(input).diagnostics[0]?.id, "redirect-format.rule-limit");
  const invalid = previewRedirectFormats({ ...input, base: "/docs/", origin: "https://example.test/path" });
  assert.deepEqual(invalid.diagnostics.map(({ id }) => id), ["redirect-format.invalid-base", "redirect-format.invalid-origin"]);
});
