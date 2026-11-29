import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readThemeSocial, resolveThemeSocial } from "../../src/render/theme-social.ts";
import type { Diagnostic } from "../../src/contracts/index.ts";
import { buildWith, PRESETS, tree, type Built } from "./theme-fixture.ts";

const errors = (built: Built): Diagnostic[] => built.result.diagnostics.filter((d) => d.severity === "error");

test("the social output receives the theme root, the resolved tokens, and the fonts", async () => {
  const parent = mkdtempSync(join(tmpdir(), "social-theme-"));
  try {
    const outputsDir = join(parent, "outputs");
    tree(outputsDir, {
      "probe.ts": `export const probe = { name: "probe", run: async (_site: unknown, ctx: { build?: unknown }) => [{ path: "probe.json", contents: JSON.stringify(ctx.build) }] };\n`,
    });
    const built = await buildWith({ parent, preset: "cool", outputsDir });
    assert.deepEqual(errors(built), []);
    const seen = JSON.parse(readFileSync(join(built.out, "probe.json"), "utf8")) as { themeRoot: string; themeSocial: { templates: string; tokens: Record<string, string>; fonts: string[] } };
    assert.equal(seen.themeRoot, built.theme);
    assert.deepEqual(seen.themeSocial, { templates: "social", tokens: PRESETS.cool, fonts: ["fonts/geist-sans-latin-400-normal.woff"] });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("the site's theme.options reach the theme's resolve", async () => {
  const parent = mkdtempSync(join(tmpdir(), "social-theme-"));
  try {
    const outputsDir = join(parent, "outputs");
    tree(outputsDir, {
      "probe.ts": `export const probe = { name: "probe", run: async (_site: unknown, ctx: { build?: { themeSocial?: unknown } }) => [{ path: "probe.json", contents: JSON.stringify(ctx.build?.themeSocial) }] };\n`,
    });
    const warm = await buildWith({ parent, preset: "warm", outputsDir });
    const tokens = (JSON.parse(readFileSync(join(warm.out, "probe.json"), "utf8")) as { tokens: unknown }).tokens;
    assert.deepEqual(tokens, PRESETS.warm);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a theme without social builds as before: no theme build data, no image without a site template", async () => {
  const parent = mkdtempSync(join(tmpdir(), "social-theme-"));
  try {
    const outputsDir = join(parent, "outputs");
    tree(outputsDir, {
      "probe.ts": `export const probe = { name: "probe", run: async (_site: unknown, ctx: { build?: Record<string, unknown> }) => [{ path: "probe.json", contents: JSON.stringify({ themeSocial: ctx.build?.themeSocial ?? null }) }] };\n`,
    });
    const built = await buildWith({
      parent,
      outputsDir,
      themeExtra: { "src/index.ts": 'export const theme = { name: "plain", folders: ["layouts"] };\n' },
    });
    assert.deepEqual(errors(built), []);
    assert.deepEqual(JSON.parse(readFileSync(join(built.out, "probe.json"), "utf8")), { themeSocial: null });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a theme without social and a site with social and no template draws nothing", async () => {
  const built = await buildWith({ themeExtra: { "src/index.ts": 'export const theme = { name: "plain", folders: ["layouts"] };\n' } });
  try {
    assert.deepEqual(errors(built), []);
    assert.equal(existsSync(join(built.out, "assets/social/index.png")), false);
    assert.doesNotMatch(readFileSync(join(built.out, "index.html"), "utf8"), /og:image/);
  } finally {
    rmSync(built.parent, { recursive: true, force: true });
  }
});

test("social as a field of theme works the same as its own export", async () => {
  const built = await buildWith({
    themeExtra: {
      "src/index.ts": `export const theme = { name: "t", folders: ["layouts"], social: { resolve: () => ({ tokens: { bg: "#14213d", accent: "#fca311", ink: "#ffffff", family: "Geist", "title-size": "76" }, fonts: ["fonts/geist-sans-latin-400-normal.woff"] }) } };\n`,
    },
  });
  try {
    assert.deepEqual(errors(built), []);
    assert.ok(existsSync(join(built.out, "assets/social/index.png")));
  } finally {
    rmSync(built.parent, { recursive: true, force: true });
  }
});

test("a manifest social of the wrong shape is reported at the manifest and the build still finishes", async () => {
  const built = await buildWith({ themeExtra: { "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\nexport const social = { templates: "social" };\n' } });
  try {
    const found = built.result.diagnostics.filter((d) => d.id === "registry.invalid-social");
    assert.equal(found.length, 1);
    assert.equal(found[0]!.pos?.file, "src/index.ts");
    assert.match(found[0]!.message, /resolve/);
    assert.equal(existsSync(join(built.out, "index.html")), true);
  } finally {
    rmSync(built.parent, { recursive: true, force: true });
  }
});

test("readThemeSocial: accepts a valid hook, refuses a bad shape, and refuses templates outside the theme", () => {
  const resolve = () => ({ tokens: {}, fonts: [] });
  const none: Diagnostic[] = [];
  assert.equal(readThemeSocial(undefined, none), undefined);
  assert.deepEqual(none, []);
  assert.ok(readThemeSocial({ resolve }, none));
  assert.ok(readThemeSocial({ templates: "cards/social", resolve }, none));
  assert.deepEqual(none, []);
  for (const raw of [null, 3, "x", {}, { resolve: 1 }, { resolve, templates: "../out" }, { resolve, templates: "/abs" }, { resolve, templates: "" }, { resolve, templates: 4 }]) {
    const found: Diagnostic[] = [];
    assert.equal(readThemeSocial(raw, found), undefined, JSON.stringify(raw));
    assert.equal(found.length, 1);
    assert.equal(found[0]!.id, "registry.invalid-social");
  }
});

test("resolveThemeSocial: keeps good tokens and fonts, reports and drops bad ones", () => {
  const found: Diagnostic[] = [];
  const resolved = resolveThemeSocial(
    {
      resolve: () => ({
        tokens: { bg: "#112233", "alpha-bg": "#11223344", size: "-4.5", family: "Geist Sans", "Bad": "#fff", url: "url(https://x)", markup: "<b>", num: 12 as unknown as string },
        fonts: ["fonts/a.woff", "../outside.woff", "/abs.woff"],
      }),
    },
    {},
    found,
  );
  assert.deepEqual(resolved, { templates: "social", tokens: { "alpha-bg": "#11223344", bg: "#112233", family: "Geist Sans", size: "-4.5" }, fonts: ["fonts/a.woff"] });
  assert.equal(found.length, 6);
  assert.ok(found.every((d) => d.id === "registry.invalid-social" && d.severity === "error"));
});

test("resolveThemeSocial: a throwing or malformed resolve is reported and gives no tokens", () => {
  for (const resolve of [
    () => {
      throw new Error("boom");
    },
    () => null,
    () => ({ tokens: [], fonts: "x" }),
  ]) {
    const found: Diagnostic[] = [];
    const resolved = resolveThemeSocial({ templates: "cards", resolve: resolve as never }, {}, found);
    assert.equal(resolved.templates, "cards");
    assert.deepEqual(resolved.tokens, {});
    assert.deepEqual(resolved.fonts, []);
    assert.ok(found.length >= 1);
  }
});
