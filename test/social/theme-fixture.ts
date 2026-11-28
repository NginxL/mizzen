import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "../../src/pipeline/build.ts";

/** The fonts the social fixtures ship; a test theme copies one so its images draw without any system font. */
const FONTS = fileURLToPath(new URL("../../fixtures/social-site/fonts/", import.meta.url));

/** Writes `files` under `root`, making folders as needed. */
export function tree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** A template that fills its colors, its size, and its font family from tokens. */
export function template(accentToken = "accent"): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="token(bg)"/>
  <rect x="80" y="80" width="64" height="8" fill="token(${accentToken})"/>
  <text data-slot="title" x="80" y="260" data-width="1040" data-max-lines="3" font-family="token(family)" font-size="token(title-size)" data-min-size="40" fill="token(ink)">Page title</text>
</svg>
`;
}

/** The two presets of the test theme, chosen by the site's `theme.options.preset`. */
export const PRESETS = {
  warm: { bg: "#14213d", accent: "#fca311", ink: "#ffffff", family: "Geist", "title-size": "76" },
  cool: { bg: "#0b3d2e", accent: "#3ddc97", ink: "#f0fff4", family: "Geist", "title-size": "64" },
} as const;

/**
 * Writes a test theme with two presets and two templates (`default`, which uses the accent, and `badge`, which does
 * not), plus one font. `extra` adds or replaces files.
 */
export function writeTheme(root: string, extra: Readonly<Record<string, string>> = {}): void {
  tree(root, {
    "src/index.ts": `const presets = ${JSON.stringify(PRESETS)};
export const theme = { name: "test-theme", folders: ["layouts"] };
export const social = {
  templates: "social",
  resolve(options: Record<string, unknown>) {
    const name = typeof options.preset === "string" ? options.preset : "warm";
    return { tokens: presets[name as keyof typeof presets], fonts: ["fonts/geist-sans-latin-400-normal.woff"] };
  },
};
`,
    "layouts/doc.ts": "export default (p: any) => `<html><head><title>${p.page.title}</title></head><body>${p.page.html}</body></html>`;\n",
    "social/default.svg": template(),
    "social/badge.svg": template("ink"),
    ...extra,
  });
  mkdirSync(join(root, "fonts"), { recursive: true });
  copyFileSync(join(FONTS, "geist-sans-latin-400-normal.woff"), join(root, "fonts/geist-sans-latin-400-normal.woff"));
}

/** Writes a small site that turns `social` on and picks a preset. */
export function writeSite(
  root: string,
  options: { readonly preset?: string; readonly social?: string; readonly extra?: Readonly<Record<string, string>> } = {},
): void {
  const preset = options.preset === undefined ? "" : `theme:\n  options:\n    preset: ${options.preset}\n`;
  tree(root, {
    "mizzen.yml": `title: Evergreen\nurl: https://example.com\n${options.social ?? "social: {}"}\n${preset}`,
    "index.md": "---\ntitle: Home\nlayout: doc\n---\n\nHello\n",
    "guide.md": "---\ntitle: Install Evergreen\nlayout: doc\n---\n\nSteps\n",
    ...options.extra,
  });
}
export interface Built {
  readonly parent: string;
  readonly theme: string;
  readonly site: string;
  readonly out: string;
  readonly result: Awaited<ReturnType<typeof build>>;
}

/** Builds a fresh site against a fresh test theme. The caller removes `parent`. */
export async function buildWith(options: {
  readonly preset?: string;
  readonly social?: string;
  readonly themeExtra?: Record<string, string>;
  readonly siteExtra?: Record<string, string>;
  readonly outputsDir?: string;
  readonly cacheDir?: string;
  readonly parent?: string;
  /** Runs after the theme and site are written and before the build, to add links or other odd files. */
  readonly before?: (paths: { readonly parent: string; readonly theme: string; readonly site: string }) => void;
}): Promise<Built> {
  const parent = options.parent ?? mkdtempSync(join(tmpdir(), "social-theme-"));
  const theme = join(parent, "theme");
  const site = join(parent, "site");
  const out = join(parent, "out");
  writeTheme(theme, options.themeExtra);
  writeSite(site, {
    ...(options.preset === undefined ? {} : { preset: options.preset }),
    ...(options.social === undefined ? {} : { social: options.social }),
    ...(options.siteExtra === undefined ? {} : { extra: options.siteExtra }),
  });
  options.before?.({ parent, theme, site });
  const result = await build({
    root: site,
    out,
    themeRoot: theme,
    defaultLayout: "doc",
    ...(options.outputsDir === undefined ? {} : { outputsDir: options.outputsDir }),
    ...(options.cacheDir === undefined ? {} : { cache: true, cacheDir: options.cacheDir }),
  });
  return { parent, theme, site, out, result };
}

