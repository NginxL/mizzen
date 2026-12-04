import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RedirectFormatResult } from "../../src/contracts/redirect-formats.ts";
import type { CaseContext } from "./cases.ts";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/verified-change/redirect-formats", import.meta.url));

export function acceptRedirectFormats({ dir, mizzen }: CaseContext): string {
  cpSync(FIXTURE, dir, { recursive: true });
  const read = (name: string): string => readFileSync(join(dir, name), "utf8");
  const invoke = (file: string, from: string, to: string, out?: string, status = 0): RedirectFormatResult => {
    const result = mizzen(["import", "redirects", file, "--from", from, "--to", to, "--base", "/docs",
      "--origin", "https://docs.example.test", ...(out === undefined ? [] : ["--out", out])], dir);
    assert.equal(result.status, status, result.stderr || result.stdout);
    return JSON.parse(result.stdout) as RedirectFormatResult;
  };

  const source = read("netlify.txt");
  const native = invoke("netlify.txt", "netlify", "netlify", undefined, 1);
  assert.equal(native.format, 1);
  assert.equal(native.output.contents, read("expected-netlify.txt"));
  assert.equal(native.rules[2]?.query, "netlify-native");
  const preview = invoke("netlify.txt", "netlify", "vercel", "blocked.json", 1);
  assert.equal(preview.output.contents, read("expected-portable.json"));
  assert.deepEqual(preview, invoke("netlify.txt", "netlify", "vercel", undefined, 1));
  for (const finding of preview.diagnostics) assert.equal(finding.pos?.file, "netlify.txt");
  assert.deepEqual(preview.diagnostics.map(({ id, pos }) => [id, pos?.line, pos?.column]), JSON.parse(read("expected-diagnostics.json")));
  assert.deepEqual(preview.accuracy.counts.blocks, { full: 2, approximate: 0, manual: 9 });
  assert.equal(read("netlify.txt"), source);
  assert.equal(existsSync(join(dir, "blocked.json")), false);

  const nativeWrite = invoke("expected-netlify.txt", "netlify", "netlify", "native.txt");
  assert.equal(read("native.txt"), read("expected-netlify.txt"));
  const nativeRead = invoke("native.txt", "netlify", "netlify");
  assert.equal(nativeRead.rules[2]?.destination, "/docs?lang=en#top");
  invoke("native.txt", "netlify", "netlify", "native.txt", 2);
  assert.equal(read("native.txt"), read("expected-netlify.txt"));

  const vercel = invoke("expected-portable.txt", "netlify", "vercel", "vercel.json");
  const cloudflare = invoke("vercel.json", "vercel", "cloudflare", "_redirects");
  const netlify = invoke("_redirects", "cloudflare", "netlify", "back.txt");
  assert.equal(read("vercel.json"), read("expected-portable.json"));
  assert.equal(read("_redirects"), read("expected-cloudflare.txt"));
  assert.equal(read("back.txt"), read("expected-portable.txt"));
  const destinations = (report: RedirectFormatResult): string[] => report.rules.map((rule) => rule.destination);
  assert.deepEqual(destinations(native), destinations(nativeWrite));
  assert.deepEqual(destinations(nativeWrite), destinations(nativeRead));
  assert.deepEqual(destinations(preview), destinations(netlify));
  assert.deepEqual(destinations(vercel), destinations(cloudflare));
  assert.deepEqual(destinations(cloudflare), destinations(netlify));
  return "2 destinations preserved through Netlify → Vercel → Cloudflare → Netlify; fixed query preserved natively; 9 positioned manual findings";
}
