/**
 * The importer `mizzen import docsify` selects: a Docsify site. `index.html` names the homepage, sidebar, cover,
 * navbar, router mode, aliases, and plugins in `window.$docsify`; Markdown pages keep their route as a static page,
 * the sidebar and navbar become the generated navigation, the cover is merged above the home page, and a route alias
 * becomes a redirect. An unsupported plugin, sidebar construct, or Vue expression is reported at its line rather than
 * guessed or dropped.
 */
import { basename, posix } from "node:path";
import { stringify } from "yaml";
import type { Diagnostic, NavItem } from "../../contracts/index.ts";
import type { ImportedAsset, ImportedConfig, ImportedPage, ImportFile, Importer, ImportSource } from "../contract.ts";
import { NAVIGATION_DESTINATION, pageUrl } from "../mapping.ts";
import { ASSET_EXTENSIONS } from "../plain.ts";
import { DOCSIFY_FILES, DOCSIFY_SHELL, readDocsifyConfigurationOf } from "./config.ts";
import { convertDocsifyPage, coverBackgroundFinding, coverBackgroundLines, splitFrontMatter } from "./page.ts";
import { readDocsifyNav } from "./sidebar.ts";

const MARKDOWN = /\.(?:md|markdown)$/iu;

/** A one-line diagnostic at a source line. */
function finding(
  id: string,
  severity: "error" | "warning",
  message: string,
  file: string,
  line: number,
  column = 1,
): Diagnostic {
  return { id, severity, message, pos: { file, line, column, endLine: line, endColumn: column } };
}

/** Compares by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The destination of one Markdown file: the homepage becomes `index.md`, and a folder README becomes its `index.md`. */
function destinationOf(path: string, homepage: string): string {
  if (path === homepage) return "index.md";
  const withoutExtension = path.replace(MARKDOWN, "");
  const name = posix.basename(withoutExtension);
  if (name === "README" || name === "index") {
    const folder = posix.dirname(withoutExtension);
    return folder === "." ? "index.md" : `${folder}/index.md`;
  }
  return `${withoutExtension}.md`;
}

/** The Docsify route of a Markdown file: its path without the extension, or its folder for a README. */
function routeKey(path: string): string {
  const withoutExtension = path.replace(MARKDOWN, "");
  const name = posix.basename(withoutExtension);
  const folder = posix.dirname(withoutExtension);
  if (name === "README" || name === "index") return folder === "." ? "" : folder;
  return withoutExtension;
}

/**
 * The destination of one static file. The content model skips a folder whose name starts with `_`, so Docsify's
 * `_media` moves under `assets/` and stays published; every other file keeps its path.
 */
function assetDestination(path: string): string {
  return (path.split("/")[0] ?? "").startsWith("_") ? `assets/${path.slice(1)}` : path;
}

/** A route as a link writes it: no leading or trailing slash, no extension, no query or fragment. */function normalizeRoute(route: string): string {
  const path = (route.split(/[?#]/u)[0] ?? "").replace(/^\/+|\/+$/gu, "");
  return routeKey(path === "" ? "README.md" : path);
}

/** The generated config: the site name and the redirects the aliases need. */
function generatedConfig(name: string, redirects: Record<string, string>): string {
  const data: Record<string, unknown> = { title: name };
  if (Object.keys(redirects).length > 0) data.redirects = redirects;
  return stringify(data);
}

/** Why a Docsify file has no page, by the name Docsify gives it. */
function specialReason(path: string, config: { readonly sidebar?: string; readonly coverpage?: string; readonly navbar?: string }): string | undefined {
  const name = posix.basename(path);
  const folder = posix.dirname(path);
  if (name === DOCSIFY_FILES.sidebar) {
    if (path === config.sidebar) return `merged into ${NAVIGATION_DESTINATION}`;
    return folder === "." ? `not enabled by ${DOCSIFY_SHELL}` : "a folder-level Docsify sidebar; a person must merge it";
  }
  if (name === DOCSIFY_FILES.navbar) {
    if (path === config.navbar) return `merged into ${NAVIGATION_DESTINATION}`;
    return folder === "." ? `not enabled by ${DOCSIFY_SHELL}` : "a folder-level Docsify navbar; a person must merge it";
  }
  if (name === DOCSIFY_FILES.coverpage) {
    if (path === config.coverpage) return "merged above the home page";
    return folder === "." ? `not enabled by ${DOCSIFY_SHELL}` : "a folder-level Docsify cover; a person must merge it";
  }
  return undefined;
}

export const docsifyImporter: Importer = {
  name: "docsify",
  description: "a Docsify site",
  import(source) {
    const fallback: ImportedConfig = { contents: `title: ${JSON.stringify(basename(source.root) || "Docsify site")}\n` };
    const shell = source.files.includes(DOCSIFY_SHELL) ? source.read(DOCSIFY_SHELL) : undefined;
    if (shell === undefined) {
      return {
        files: [],
        pages: [],
        assets: [],
        config: fallback,
        diagnostics: [finding("docsify.config-missing", "error", `the source holds no ${DOCSIFY_SHELL}.`, DOCSIFY_SHELL, 1)],
      };
    }

    const parsed = readDocsifyConfigurationOf(DOCSIFY_SHELL, shell);
    const config = parsed.config;
    if (config === undefined) {
      return {
        files: [{ path: DOCSIFY_SHELL, kind: "config" }],
        pages: [],
        assets: [],
        config: fallback,
        diagnostics: parsed.diagnostics,
      };
    }

    const diagnostics: Diagnostic[] = [...parsed.diagnostics];
    const files: ImportFile[] = [{ path: DOCSIFY_SHELL, kind: "config" }];
    const assets: ImportedAsset[] = [];
    const candidates: { readonly path: string; readonly destination: string }[] = [];
    const special = { ...(config.sidebar === undefined ? {} : { sidebar: config.sidebar }), ...(config.coverpage === undefined ? {} : { coverpage: config.coverpage }), ...(config.navbar === undefined ? {} : { navbar: config.navbar }) };

    for (const path of source.files) {
      if (path === DOCSIFY_SHELL) continue;
      const reason = specialReason(path, special);
      if (reason !== undefined) {
        files.push({ path, kind: "unsupported", reason });
        continue;
      }
      if (MARKDOWN.test(path)) {
        files.push({ path, kind: "content" });
        candidates.push({ path, destination: destinationOf(path, config.homepage) });
        continue;
      }
      if (/\.html?$/iu.test(path)) {
        files.push({ path, kind: "unsupported", reason: "HTML page; convert it to Markdown by hand" });
        continue;
      }
      if (ASSET_EXTENSIONS.has(posix.extname(path).toLowerCase())) {
        files.push({ path, kind: "asset" });
        assets.push({ source: path, destination: assetDestination(path) });
        continue;
      }
      files.push({ path, kind: "unsupported", reason: "not a Markdown page, the Docsify shell, or a static file" });
    }

    const routeOf = new Map<string, { readonly source: string; readonly destination: string; readonly url: string }>();
    for (const candidate of candidates) {
      routeOf.set(routeKey(candidate.path), { source: candidate.path, destination: candidate.destination, url: pageUrl(candidate.destination) });
    }
    const homepage = candidates.find((candidate) => candidate.path === config.homepage);
    if (homepage === undefined) {
      const line = config.settings.find((setting) => setting.key === "homepage")?.line ?? 1;
      diagnostics.push(
        finding("docsify.homepage", "error", `\`${config.homepage}\` is the home page but the source does not hold it.`, DOCSIFY_SHELL, line),
      );
    } else {
      routeOf.set("", { source: homepage.path, destination: homepage.destination, url: pageUrl(homepage.destination) });
    }

    const resolveUrl = (route: string): string | undefined => routeOf.get(normalizeRoute(route))?.url;
    const resolvePath = (route: string): string | undefined => {
      const target = routeOf.get(normalizeRoute(route));
      return target === undefined ? undefined : `/${target.source}`;
    };

    const pages: ImportedPage[] = [];
    for (const candidate of candidates) {
      const page = convertDocsifyPage(source.read(candidate.path), candidate.path, resolvePath);
      diagnostics.push(...page.diagnostics);
      let contents = page.contents;
      let blocks: readonly { readonly line: number; readonly status: "approximate"; readonly note: string }[] = [];
      if (candidate.path === config.homepage && config.coverpage !== undefined) {
        if (!source.files.includes(config.coverpage)) {
          const line = config.settings.find((setting) => setting.key === "coverpage")?.line ?? 1;
          diagnostics.push(
            finding("docsify.config-path", "error", `\`${config.coverpage}\` is the cover page but the source does not hold it.`, DOCSIFY_SHELL, line),
          );
        } else {
          const cover = convertDocsifyPage(source.read(config.coverpage), config.coverpage, resolvePath);
          diagnostics.push(...cover.diagnostics);
          for (const line of coverBackgroundLines(cover.contents)) diagnostics.push(coverBackgroundFinding(config.coverpage, line));
          const coverBody = splitFrontMatter(cover.contents).body.trim();
          if (coverBody !== "") {
            const home = splitFrontMatter(contents);
            contents = `${home.prefix}${coverBody}\n\n${home.body}`;
            blocks = [{ line: 1, status: "approximate", note: `the cover page from \`${config.coverpage}\` is merged above this page` }];
          }
        }
      }
      pages.push({
        source: candidate.path,
        destination: candidate.destination,
        contents,
        ...(blocks.length === 0 ? {} : { blocks }),
      });
    }

    const navigation = { main: [] as NavItem[], docs: [] as NavItem[] };
    for (const [key, path] of [
      ["main", config.navbar],
      ["docs", config.sidebar],
    ] as const) {
      if (path === undefined) continue;
      if (!source.files.includes(path)) {
        const line = config.settings.find((setting) => setting.key === (key === "main" ? "loadNavbar" : "loadSidebar"))?.line ?? 1;
        diagnostics.push(
          finding("docsify.config-path", "error", `\`${path}\` is the ${key === "main" ? "navbar" : "sidebar"} but the source does not hold it.`, DOCSIFY_SHELL, line),
        );
        continue;
      }
      const nav = readDocsifyNav(source.read(path), path, resolveUrl);
      diagnostics.push(...nav.diagnostics);
      navigation[key].push(...nav.items);
    }
    const navLists: Record<string, readonly NavItem[]> = {};
    if (navigation.main.length > 0) navLists.main = navigation.main;
    if (navigation.docs.length > 0) navLists.docs = navigation.docs;
    const generatedNavigation: ImportedConfig | undefined =
      Object.keys(navLists).length === 0
        ? undefined
        : { ...(config.sidebar === undefined ? {} : { source: config.sidebar }), contents: stringify(navLists) };

    const redirects = new Map<string, string>();
    for (const alias of config.aliases) {
      const target = routeOf.get(normalizeRoute(alias.to));
      if (target === undefined) {
        diagnostics.push(
          finding("docsify.alias", "warning", `alias \`${alias.from}\` names \`${alias.to}\`, which no imported page answers at; no redirect is kept.`, DOCSIFY_SHELL, alias.line),
        );
        continue;
      }
      redirects.set(`/${normalizeRoute(alias.from)}`, target.url);
    }
    const redirectMap: Record<string, string> = {};
    for (const key of [...redirects.keys()].sort(byCodePoint)) redirectMap[key] = redirects.get(key)!;

    return {
      files,
      pages,
      assets,
      config: { source: DOCSIFY_SHELL, contents: generatedConfig(config.name ?? (basename(source.root) || "Docsify site"), redirectMap) },
      ...(generatedNavigation === undefined ? {} : { navigation: generatedNavigation }),
      diagnostics,
    };
  },
};
