import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Diagnostic, ThemeSocial, ThemeSocialResolved } from "../../src/contracts/index.ts";
import { resolveThemeSocial } from "../../src/render/theme-social.ts";

/** A theme's social hook written against the contracts entry alone: if the types change shape, this stops compiling. */
const social: ThemeSocial = {
  templates: "social",
  resolve(options): ThemeSocialResolved {
    const dark = options.mode === "dark";
    return { tokens: { bg: dark ? "#000000" : "#ffffff", "title-size": "72" }, fonts: ["fonts/a.woff"] };
  },
};

test("a theme social hook is typed by the contracts entry and the engine reads what it returns", () => {
  const found: Diagnostic[] = [];
  const resolved = resolveThemeSocial(social, { mode: "dark" }, found);
  assert.deepEqual(resolved, { templates: "social", tokens: { bg: "#000000", "title-size": "72" }, fonts: ["fonts/a.woff"] });
  assert.deepEqual(found, []);
});

test("templates is optional and defaults to the social folder", () => {
  const minimal: ThemeSocial = { resolve: () => ({ tokens: {}, fonts: [] }) };
  assert.equal(resolveThemeSocial(minimal, {}, []).templates, "social");
});

test("the contracts entry exports the theme social types and the contracts README lists theme.ts", () => {
  const index = readFileSync(fileURLToPath(new URL("../../src/contracts/index.ts", import.meta.url)), "utf8");
  assert.match(index, /export type \{ ThemeSocial, ThemeSocialResolved \} from "\.\/theme\.ts";/);
  const readme = readFileSync(fileURLToPath(new URL("../../src/contracts/README.md", import.meta.url)), "utf8");
  assert.match(readme, /theme\.ts/);
});
