/**
 * The engine's side of a theme's social contract (`src/contracts/theme.ts`): checks the shape of the `social` a theme's
 * manifest exports, and calls its `resolve` once per build. The engine reads tokens and fonts as data; it knows no
 * theme name and no preset name.
 */
import { isAbsolute, normalize } from "node:path";
import type { Diagnostic } from "../contracts/diagnostic.ts";
import type { OutputThemeSocial } from "../contracts/output.ts";
import type { ThemeSocial } from "../contracts/theme.ts";

/** The folder of templates when a theme names none. */
export const DEFAULT_SOCIAL_FOLDER = "social";

/** A token name. */
export const TOKEN_NAME = /^[a-z][a-z0-9-]*$/;
/** The three kinds of token value: a color, a plain number, or a font family name. */
const TOKEN_VALUE = /^(?:#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?|-?\d+(?:\.\d+)?|[A-Za-z][A-Za-z0-9 _-]*)$/;

const MANIFEST = "src/index.ts";
const AT = { file: MANIFEST, line: 1, column: 1, endLine: 1, endColumn: 1 };

function problem(message: string, help: string): Diagnostic {
  return { id: "registry.invalid-social", severity: "error", message: `Theme manifest in "${MANIFEST}": ${message}`, pos: AT, help };
}

/** True for a path that stays inside the folder it is relative to. */
function stays(path: string): boolean {
  if (path === "" || isAbsolute(path) || path.includes("\\")) return false;
  const normal = normalize(path);
  return normal !== ".." && !normal.startsWith("../") && normal !== ".";
}

/**
 * Reads the `social` the manifest exports. A shape the contract does not allow is reported and the theme counts as
 * having no `social`, so the site still builds with the 0.2.7 behavior.
 */
export function readThemeSocial(raw: unknown, diagnostics: Diagnostic[]): ThemeSocial | undefined {
  if (raw === undefined) return undefined;
  const help = "Export `social` as `{ templates?: string, resolve(options) }`; see ThemeSocial in the contracts entry.";
  if (typeof raw !== "object" || raw === null || typeof (raw as { resolve?: unknown }).resolve !== "function") {
    diagnostics.push(problem("`social` must be an object with a `resolve` function.", help));
    return undefined;
  }
  const templates = (raw as { templates?: unknown }).templates;
  if (templates !== undefined && (typeof templates !== "string" || !stays(templates))) {
    diagnostics.push(problem("`social.templates` must be a folder inside the theme, relative to its root.", help));
    return undefined;
  }
  return raw as ThemeSocial;
}

/**
 * Calls `social.resolve(options)` and checks what it returns. A token with a bad name or value, a font path that
 * leaves the theme, and a failed call are each reported; the good tokens and fonts are kept.
 */
export function resolveThemeSocial(social: ThemeSocial, options: Readonly<Record<string, unknown>>, diagnostics: Diagnostic[]): OutputThemeSocial {
  const templates = social.templates ?? DEFAULT_SOCIAL_FOLDER;
  let result: unknown;
  try {
    result = social.resolve(options);
  } catch (error) {
    diagnostics.push(problem(`\`social.resolve\` failed: ${error instanceof Error ? error.message : String(error)}.`, "Fix the theme's `resolve`, or check the site's `theme.options`."));
    return { templates, tokens: {}, fonts: [] };
  }
  if (typeof result !== "object" || result === null) {
    diagnostics.push(problem("`social.resolve` must return `{ tokens, fonts }`.", "Return an object with a `tokens` record and a `fonts` list."));
    return { templates, tokens: {}, fonts: [] };
  }
  const { tokens: rawTokens, fonts: rawFonts } = result as { tokens?: unknown; fonts?: unknown };
  const tokens: Record<string, string> = {};
  if (typeof rawTokens !== "object" || rawTokens === null || Array.isArray(rawTokens)) {
    diagnostics.push(problem("`social.resolve` must return `tokens` as an object of strings.", "Return `tokens` as `{ name: value }`."));
  } else {
    for (const name of Object.keys(rawTokens).sort()) {
      const value = (rawTokens as Record<string, unknown>)[name];
      if (!TOKEN_NAME.test(name)) {
        diagnostics.push(problem(`the social token name "${name}" is not allowed.`, "A token name is lowercase letters, digits, and hyphens, and starts with a letter."));
      } else if (typeof value !== "string" || !TOKEN_VALUE.test(value)) {
        diagnostics.push(problem(`the social token "${name}" has a value that is not a color, a number, or a font family name.`, "Use `#rrggbb`, `#rrggbbaa`, a plain number, or a font family name."));
      } else tokens[name] = value;
    }
  }
  const fonts: string[] = [];
  if (!Array.isArray(rawFonts) || rawFonts.some((font) => typeof font !== "string")) {
    diagnostics.push(problem("`social.resolve` must return `fonts` as a list of paths.", "Return `fonts` as paths relative to the theme root."));
  } else {
    for (const font of rawFonts as string[]) {
      if (stays(font)) fonts.push(font);
      else diagnostics.push(problem(`the social font "${font}" is not a path inside the theme.`, "Give font paths relative to the theme root."));
    }
  }
  return { templates, tokens, fonts };
}
