import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildWith, PRESETS, template } from "./theme-fixture.ts";

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const png = (out: string, name = "index"): Uint8Array => readFileSync(join(out, `assets/social/${name}.png`));
const clean = (...dirs: string[]): void => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
};
const summary = (built: Awaited<ReturnType<typeof buildWith>>): string => built.result.diagnostics.find((d) => d.id === "social.images")?.message ?? "";

test("two presets give two different images and one preset gives the same image twice", async () => {
  const warm = await buildWith({ preset: "warm" });
  const warmAgain = await buildWith({ preset: "warm" });
  const cool = await buildWith({ preset: "cool" });
  try {
    assert.deepEqual(warm.result.diagnostics.filter((d) => d.severity === "error"), []);
    assert.equal(sha(png(warm.out)), sha(png(warmAgain.out)));
    assert.notEqual(sha(png(warm.out)), sha(png(cool.out)));
  } finally {
    clean(warm.parent, warmAgain.parent, cool.parent);
  }
});

const ACCENT_THEME = `export const theme = { name: "t", folders: ["layouts"] };
export const social = {
  resolve(options: Record<string, unknown>) {
    const base = ${JSON.stringify(PRESETS.warm)};
    return { tokens: { ...base, accent: String(options.accent ?? base.accent) }, fonts: ["fonts/geist-sans-latin-400-normal.woff"] };
  },
};
`;
const config = (accent: string): string => `title: Evergreen\nurl: https://example.com\nsocial: {}\ntheme:\n  options:\n    accent: "${accent}"\n`;

test("editing a token redraws only the images whose template uses it", async () => {
  const parent = mkdtempSync(join(tmpdir(), "social-tokens-"));
  try {
    const cacheDir = join(parent, "cache");
    const files = (accent: string) => ({
      themeExtra: { "src/index.ts": ACCENT_THEME },
      // `index` uses the default template (which draws the accent); `guide` uses badge (which does not).
      siteExtra: { "mizzen.yml": config(accent), "guide.md": "---\ntitle: Guide\nlayout: doc\nsocial: badge\n---\n\nSteps\n" },
      cacheDir,
    });
    const first = await buildWith({ parent, ...files("#fca311") });
    assert.match(summary(first), /2 drawn, 0 reused/);
    const before = sha(png(first.out, "index"));
    // Drop the whole-build entry so the second build runs the outputs and the image cache is what answers.
    for (const entry of readdirSync(cacheDir)) if (entry !== "social-images") rmSync(join(cacheDir, entry), { recursive: true, force: true });
    const second = await buildWith({ parent, ...files("#fca311") });
    assert.match(summary(second), /0 drawn, 2 reused/);
    const edited = await buildWith({ parent, ...files("#ff0000") });
    assert.match(summary(edited), /1 drawn, 1 reused/);
    assert.notEqual(sha(png(edited.out, "index")), before);
  } finally {
    clean(parent);
  }
});

test("an unknown token is reported at the attribute and names the known tokens", async () => {
  const built = await buildWith({ themeExtra: { "social/default.svg": template("nope") } });
  try {
    const found = built.result.diagnostics.filter((d) => d.id === "social.token-unknown");
    assert.equal(found.length, 1);
    assert.match(found[0]!.message, /nope/);
    assert.match(found[0]!.help ?? "", /accent/);
    assert.equal(found[0]!.pos?.file, "social/default.svg");
    assert.equal(existsSync(join(built.out, "assets/social/index.png")), false);
  } finally {
    clean(built.parent);
  }
});

test("a token in href, xlink:href, or style is refused", async () => {
  for (const attribute of ['href="token(bg)"', 'xlink:href="token(bg)"', 'style="fill: token(bg)"']) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1200" height="630"><image ${attribute} width="10" height="10"/><text data-slot="title" x="80" y="260" data-width="1040" font-family="Geist" font-size="64">T</text></svg>\n`;
    const built = await buildWith({ themeExtra: { "social/default.svg": svg } });
    try {
      assert.ok(built.result.diagnostics.some((d) => d.id === "social.token-forbidden"), attribute);
      assert.equal(existsSync(join(built.out, "assets/social/index.png")), false, attribute);
    } finally {
      clean(built.parent);
    }
  }
});

test("theme fonts load after the site's and draw a template that names no site font", async () => {
  // The default template draws "Geist", which only the theme ships; a font the site declares is loaded first.
  const built = await buildWith({
    social: "social:\n  fonts:\n    - fonts/site.woff",
    siteExtra: { "fonts/site.woff": "not a font" },
  });
  try {
    const bad = built.result.diagnostics.filter((d) => d.id.startsWith("social.font"));
    assert.ok(bad.length >= 1, "the site's broken font is reported");
    assert.ok(bad.every((d) => !/theme/i.test(d.message)), "and it is not blamed on the theme");
  } finally {
    clean(built.parent);
  }
});

test("a theme font that is not shipped is reported against the theme", async () => {
  const built = await buildWith({
    themeExtra: {
      "src/index.ts": `export const theme = { name: "t", folders: ["layouts"] };\nexport const social = { resolve: () => ({ tokens: ${JSON.stringify(PRESETS.warm)}, fonts: ["fonts/missing.woff"] }) };\n`,
    },
  });
  try {
    const found = built.result.diagnostics.filter((d) => d.id.startsWith("social.font"));
    assert.ok(found.length >= 1);
    assert.match(found[0]!.message + (found[0]!.help ?? ""), /theme/i);
  } finally {
    clean(built.parent);
  }
});
