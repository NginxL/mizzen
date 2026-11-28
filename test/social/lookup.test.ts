import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildWith } from "./theme-fixture.ts";

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const png = (out: string, name = "index"): Uint8Array => readFileSync(join(out, `assets/social/${name}.png`));

const SITE_TEMPLATE = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#aa0000"/>
  <text data-slot="title" x="80" y="260" data-width="1040" data-max-lines="3" font-family="Geist" font-size="64" data-min-size="40" fill="#ffffff">Page title</text>
</svg>
`;

function clean(...dirs: string[]): void {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}

test("theme only: the theme's default template draws every page when the site names none", async () => {
  const built = await buildWith({});
  try {
    assert.deepEqual(built.result.diagnostics.filter((d) => d.severity !== "info"), []);
    assert.ok(existsSync(join(built.out, "assets/social/index.png")));
    assert.ok(existsSync(join(built.out, "assets/social/guide.png")));
  } finally {
    clean(built.parent);
  }
});

test("theme only: a template the site names is found in the theme folder", async () => {
  const built = await buildWith({ social: "social:\n  template: badge" });
  try {
    assert.deepEqual(built.result.diagnostics.filter((d) => d.severity === "error"), []);
    assert.ok(existsSync(join(built.out, "assets/social/index.png")));
  } finally {
    clean(built.parent);
  }
});

test("site only: a site template draws when the theme ships no social at all", async () => {
  const built = await buildWith({
    social: "social:\n  template: default",
    siteExtra: { "_templates/social/default.svg": SITE_TEMPLATE },
    themeExtra: {
      "src/index.ts": 'export const theme = { name: "plain", folders: ["layouts"] };\n',
    },
  });
  try {
    assert.deepEqual(built.result.diagnostics.filter((d) => d.severity === "error"), []);
    assert.ok(existsSync(join(built.out, "assets/social/index.png")));
  } finally {
    clean(built.parent);
  }
});

test("both: the site's template wins over the theme's of the same name", async () => {
  const themeOnly = await buildWith({ preset: "warm" });
  const both = await buildWith({ preset: "warm", siteExtra: { "_templates/social/default.svg": SITE_TEMPLATE } });
  try {
    assert.deepEqual(both.result.diagnostics.filter((d) => d.severity === "error"), []);
    assert.notEqual(sha(png(both.out)), sha(png(themeOnly.out)));
  } finally {
    clean(themeOnly.parent, both.parent);
  }
});

test("unsafe: a theme template that is a symlink out of the theme is refused", async () => {
  const built = await buildWith({
    social: "social:\n  template: evil",
    before: ({ parent, theme }) => {
      writeFileSync(join(parent, "outside.svg"), SITE_TEMPLATE);
      symlinkSync(join(parent, "outside.svg"), join(theme, "social/evil.svg"));
    },
  });
  try {
    const found = built.result.diagnostics.filter((d) => d.id.startsWith("social.template"));
    assert.equal(found.length, 1);
    assert.equal(found[0]!.id, "social.template-invalid");
    assert.match(found[0]!.message, /theme/);
    assert.equal(existsSync(join(built.out, "assets/social/index.png")), false);
  } finally {
    clean(built.parent);
  }
});

test("default fallback: a theme with no default template and a site with no template draws nothing", async () => {
  const built = await buildWith({
    before: ({ theme }) => rmSync(join(theme, "social/default.svg")),
  });
  try {
    assert.deepEqual(built.result.diagnostics.filter((d) => d.severity === "error"), []);
    assert.equal(existsSync(join(built.out, "assets/social/index.png")), false);
  } finally {
    clean(built.parent);
  }
});

test("a page can name a theme template in its front matter", async () => {
  const built = await buildWith({
    siteExtra: { "guide.md": "---\ntitle: Guide\nlayout: doc\nsocial: badge\n---\n\nSteps\n" },
  });
  try {
    assert.deepEqual(built.result.diagnostics.filter((d) => d.severity === "error"), []);
    assert.notEqual(sha(png(built.out, "guide")), sha(png(built.out, "index")));
  } finally {
    clean(built.parent);
  }
});

test("missing: the diagnostic names the site folder and the theme folder", async () => {
  const built = await buildWith({ social: "social:\n  template: nowhere" });
  try {
    const found = built.result.diagnostics.filter((d) => d.id === "social.template-missing");
    assert.equal(found.length, 1);
    assert.match(found[0]!.message, /_templates\/social\/nowhere\.svg/);
    assert.match(found[0]!.message, /social\/nowhere\.svg/);
    assert.match(found[0]!.message, /theme/i);
    assert.equal(existsSync(join(built.out, "assets/social/index.png")), false);
  } finally {
    clean(built.parent);
  }
});

