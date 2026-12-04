/**
 * The importer `mizzen import jekyll` selects: a Jekyll site. `_config.yml` names the title, collections, and permalink
 * rules; Markdown pages, posts, and output collections keep the exact URL the source answered at; a local image is
 * copied unchanged. Nothing is executed: plugins, Liquid tags, layouts, and scoped defaults are reported at their own
 * line, and a permalink the import cannot resolve leaves the page without a destination instead of a guessed URL.
 */
import { basename, extname, posix } from "node:path";
import { isMap, isScalar, isSeq, LineCounter, parseDocument, stringify } from "yaml";
import type { Diagnostic, SourcePos } from "../../contracts/index.ts";
import { normalizeBase } from "../../content/permalink.ts";
import type { ImportedAsset, ImportedConfig, ImportedPage, ImportFile, Importer } from "../contract.ts";
import { ASSET_EXTENSIONS } from "../plain.ts";
import { convertFrontMatter, liquidDiagnostics, readPage } from "./frontmatter.ts";
import {
  PERMALINK_STYLES,
  dateFromName,
  dateOf,
  expandPermalink,
  slugify,
  templateOf,
  type UrlContext,
} from "./permalink.ts";

const CONFIGS = ["_config.yml", "_config.yaml"];
const MARKDOWN = /\.(?:md|markdown)$/iu;
const LAYOUT_HTML = /\.(?:html?|liquid)$/iu;
const GENERATED = /^(?:_site|\.jekyll-cache|vendor|node_modules)(?:\/|$)/u;
const SPECIAL_DIRS = new Map([
  ["_layouts", "Jekyll layout; the destination theme's layouts replace it"],
  ["_includes", "Jekyll include; inline it or replace it in the destination theme"],
  ["_sass", "Jekyll Sass partial; the destination theme's styles replace it"],
  ["_plugins", "Jekyll plugin; its behavior has no import equivalent"],
  ["_data", "Jekyll data file; read it as page data instead"],
  ["_drafts", "Jekyll draft; publish it in the source before importing"],
]);

/** Files Jekyll serves unchanged, including common text files the base asset set does not name. */
const ASSETS: ReadonlySet<string> = new Set([
  ...ASSET_EXTENSIONS,
  ".csv",
  ".json",
  ".mp3",
  ".txt",
  ".webmanifest",
  ".xml",
  ".yml",
  ".yaml",
]);

/** One output collection as the config declares it. */
interface Collection {
  readonly name: string;
  /** The line of the collection key, for a diagnostic about its permalink. */
  readonly line: number;
  readonly output: boolean;
  readonly permalink?: { readonly template: string; readonly line: number };
}

/** One input file that becomes a page, with the facts its URL needs. */
interface Candidate {
  readonly path: string;
  readonly collection?: string;
  /** Path inside the collection, or the page path, without an extension. */
  readonly relative: string;
}

/** A diagnostic at one line of a source file. */
function finding(id: string, severity: "error" | "warning", message: string, file: string, line: number, endColumn = 1): Diagnostic {
  const pos: SourcePos = { file, line, column: 1, endLine: line, endColumn };
  return { id, severity, message, pos };
}

/** The width of a 1-based line, so a diagnostic spans the text it names. */
function widthOf(contents: string, line: number): number {
  return Math.max(contents.split(/\r?\n/u)[line - 1]?.length ?? 1, 1);
}

/** The generated config's text, with only the keys Jekyll supplied. */
function generatedConfig(
  title: string,
  description: string | undefined,
  language: string | undefined,
  url: string | undefined,
  base: string,
): string {
  const config: Record<string, unknown> = { title };
  if (description !== undefined && description.trim() !== "") config.description = description;
  if (base !== "") config.base = base;
  if (language !== undefined && language.trim() !== "" && language !== "en") config.lang = language;
  if (url !== undefined && /^https?:\/\/[^/]+$/u.test(url)) config.url = url;
  return stringify(config);
}

/** The title of an error, when `_config.yml` is missing or unreadable. */
function fallbackConfig(root: string): ImportedConfig {
  return { contents: `title: ${JSON.stringify(basename(root) || "Jekyll site")}\n` };
}

/** The folder a path starts with, when it starts with a special Jekyll folder. */
function specialReason(path: string): string | undefined {
  const head = path.split("/")[0] ?? "";
  if (path.split("/").length < 2) return undefined;
  return SPECIAL_DIRS.get(head);
}

/** A collection name from a `_name/` path, or `undefined` for an ordinary page. */
function collectionOf(path: string): string | undefined {
  const head = path.split("/")[0] ?? "";
  return head.startsWith("_") && head.length > 1 ? head.slice(1) : undefined;
}

/** The categories a page declares, as Jekyll accepts a string, a space-separated string, or a list. */
function categoriesOf(value: unknown): string[] {
  if (typeof value === "string") return value.split(/\s+/u).filter((entry) => entry !== "");
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "");
}

/** The page URL a template names with the site base in front. */
function withBase(base: string, url: string): string {
  return base === "" || url === "/" ? (url === "/" ? `${base}/` : url) : `${base}${url}`;
}

export const jekyllImporter: Importer = {
  name: "jekyll",
  description: "a Jekyll site",
  import(source) {
    const configPath = CONFIGS.find((name) => source.files.includes(name));
    if (configPath === undefined) {
      return {
        files: [],
        pages: [],
        assets: [],
        config: fallbackConfig(source.root),
        diagnostics: [
          finding("import-jekyll.config-invalid", "error", "no _config.yml or _config.yaml to read the site from", "_config.yml", 1),
        ],
      };
    }

    const lineCounter = new LineCounter();
    const configText = source.read(configPath);
    const doc = parseDocument(configText, { lineCounter });
    if (doc.errors.length > 0) {
      const error = doc.errors[0]!;
      const start = error.linePos?.[0];
      return {
        files: [{ path: configPath, kind: "config" }],
        pages: [],
        assets: [],
        config: fallbackConfig(source.root),
        diagnostics: [
          finding(
            "import-jekyll.config-invalid",
            "error",
            `${configPath} is not valid YAML: ${error.message.split("\n")[0]}`,
            configPath,
            start?.line ?? 1,
          ),
        ],
      };
    }

    const lineOf = (node: unknown): number => {
      const range = (node as { range?: readonly number[] } | null)?.range;
      return range === undefined ? 1 : lineCounter.linePos(range[0]!).line;
    };
    const textOf = (key: string): string | undefined => {
      const node = doc.get(key, true);
      return isScalar(node) && typeof node.value === "string" ? node.value : undefined;
    };

    const data = (doc.toJS() ?? {}) as Record<string, unknown>;
    const title = typeof data.title === "string" && data.title.trim() !== "" ? data.title : basename(source.root) || "Jekyll site";
    const description = typeof data.description === "string" ? data.description : undefined;
    const language = typeof data.lang === "string" ? data.lang : undefined;
    const url = typeof data.url === "string" ? data.url : undefined;
    const base = normalizeBase(typeof data.baseurl === "string" ? data.baseurl : "");
    const diagnostics: Diagnostic[] = [];

    for (const [key, id] of [
      ["theme", "import-jekyll.theme"],
      ["remote_theme", "import-jekyll.theme"],
    ] as const) {
      if (data[key] === undefined) continue;
      diagnostics.push(
        finding(id, "warning", `Jekyll \`${key}\` has no import equivalent; migrate the theme by hand.`, configPath, lineOf(doc.get(key, true)), widthOf(configText, lineOf(doc.get(key, true)))),
      );
    }
    if (data.defaults !== undefined) {
      diagnostics.push(
        finding(
          "import-jekyll.defaults",
          "warning",
          "Jekyll `defaults` are not applied; add the settings to each page or to mizzen.yml instead.",
          configPath,
          lineOf(doc.get("defaults", true)),
          widthOf(configText, lineOf(doc.get("defaults", true))),
        ),
      );
    }
    for (const plugin of pluginsOf(doc.get("plugins", true), doc.get("gems", true), lineOf)) {
      diagnostics.push(
        finding(
          "import-jekyll.plugin",
          "warning",
          `plugin \`${plugin.name}\` has no Jekyll import equivalent; its generated output needs a person.`,
          configPath,
          plugin.line,
          widthOf(configText, plugin.line),
        ),
      );
    }

    const sitePermalink = textOf("permalink");
    const sitePermalinkLine = sitePermalink === undefined ? 1 : lineOf(doc.get("permalink", true));
    const collections = collectionsOf(doc.get("collections", true), lineOf);
    const files: ImportFile[] = [{ path: configPath, kind: "config" }];
    const candidates: Candidate[] = [];
    const assets: ImportedAsset[] = [];

    for (const path of source.files) {
      if (path === configPath) continue;
      if (GENERATED.test(path)) {
        files.push({ path, kind: "unsupported", reason: "inside a generated or vendored folder, which the import never reads" });
        continue;
      }
      const special = specialReason(path);
      if (special !== undefined) {
        files.push({ path, kind: "unsupported", reason: special });
        continue;
      }
      if (MARKDOWN.test(path)) {
        const collection = collectionOf(path);
        const rest = collection === undefined ? path : path.slice(collection.length + 2);
        if (collection !== undefined && collection !== "posts") {
          const declared = collections.get(collection);
          if (declared === undefined) {
            files.push({ path, kind: "unsupported", reason: `collection \`${collection}\` is not declared in ${configPath}` });
            continue;
          }
          if (!declared.output) {
            files.push({ path, kind: "unsupported", reason: `collection \`${collection}\` does not output pages` });
            continue;
          }
        }
        candidates.push({
          path,
          ...(collection === undefined ? {} : { collection }),
          relative: rest.replace(MARKDOWN, ""),
        });
        continue;
      }
      if (LAYOUT_HTML.test(path)) {
        files.push({ path, kind: "unsupported", reason: "HTML page; convert it to Markdown by hand" });
        continue;
      }
      if (ASSETS.has(extname(path).toLowerCase())) {
        files.push({ path, kind: "asset" });
        assets.push({ source: path, destination: path });
        continue;
      }
      files.push({ path, kind: "unsupported", reason: "not a Markdown page, a Jekyll collection item, or a static file" });
    }

    const pages: ImportedPage[] = [];
    for (const candidate of candidates) {
      const contents = source.read(candidate.path);
      const page = readPage(contents, candidate.path);
      diagnostics.push(...page.diagnostics);

      const collection = candidate.collection;
      const declared = collection === undefined ? undefined : (collections.get(collection) ?? { name: collection, line: 1, output: true });
      const fileName = posix.basename(candidate.relative);
      const postName = collection === "posts" ? dateFromName(fileName) : undefined;
      const baseName = postName?.title ?? fileName;
      const slug =
        typeof page.data.slug === "string" && page.data.slug.trim() !== ""
          ? slugify(page.data.slug)
          : slugify(baseName);
      const date = dateOf(page.data.date) ?? postName?.date;
      const context: UrlContext = {
        ...(collection === undefined ? {} : { collection }),
        path: collection === "posts" ? (postName?.title ?? baseName) : collection === undefined ? posix.dirname(candidate.relative).replace(/^\.$/u, "") : candidate.relative,
        name: collection === "posts" ? baseName : fileName,
        basename: baseName,
        slug,
        categories: categoriesOf(page.data.categories ?? page.data.category),
        ...(date === undefined ? {} : { date }),
      };

      const origin = templateOrigin(candidate, page, declared, sitePermalink, sitePermalinkLine, configPath);
      const expanded = expandPermalink(origin.template, context);
      if ("problem" in expanded) {
        diagnostics.push(
          finding(
            "import-jekyll.permalink",
            "error",
            `${expanded.problem}; the page has no destination instead of a guessed URL.`,
            origin.file,
            origin.line,
          ),
        );
        files.push({ path: candidate.path, kind: "unsupported", reason: "the permalink rule cannot be resolved" });
        continue;
      }

      const destination =
        collection === undefined
          ? `${candidate.relative}.md`
          : collection === "posts"
            ? `posts/${candidate.relative}.md`
            : `${collection}/${candidate.relative}.md`;
      const converted = convertFrontMatter(contents, candidate.path, expanded.url);
      diagnostics.push(...converted.diagnostics, ...liquidDiagnostics(contents, candidate.path));
      pages.push({
        source: candidate.path,
        destination,
        contents: converted.contents,
        url: withBase(base, expanded.url),
      });
      files.push({ path: candidate.path, kind: "content" });
    }

    return {
      files,
      pages,
      assets,
      config: { source: configPath, contents: generatedConfig(title, description, language, url, base) },
      ...(base === "" ? {} : { base }),
      diagnostics,
    };
  },
};

/** The template, and where it is written, for one page. */
function templateOrigin(
  candidate: Candidate,
  page: ReturnType<typeof readPage>,
  collection: Collection | undefined,
  sitePermalink: string | undefined,
  sitePermalinkLine: number,
  configPath: string,
): { readonly template: string; readonly file: string; readonly line: number } {
  const declared = typeof page.data.permalink === "string" && page.data.permalink.trim() !== "" ? page.data.permalink : undefined;
  if (declared !== undefined) {
    return { template: templateOf(declared), file: candidate.path, line: page.permalinkLine ?? 1 };
  }
  if (collection !== undefined) {
    if (candidate.collection === "posts") {
      return sitePermalink === undefined
        ? { template: PERMALINK_STYLES.date!, file: candidate.path, line: 1 }
        : { template: templateOf(sitePermalink), file: configPath, line: sitePermalinkLine };
    }
    if (collection.permalink !== undefined) {
      return { template: collection.permalink.template, file: configPath, line: collection.permalink.line };
    }
    return { template: "/:collection/:path/", file: candidate.path, line: 1 };
  }
  if (sitePermalink === "pretty") {
    const prettyName = posix.basename(candidate.relative);
    return prettyName === "index"
      ? { template: "/:path/", file: candidate.path, line: 1 }
      : { template: "/:path/:basename/", file: configPath, line: sitePermalinkLine };
  }
  const fileName = posix.basename(candidate.relative);
  return fileName === "index"
    ? { template: "/:path/", file: candidate.path, line: 1 }
    : { template: "/:path/:basename:output_ext", file: candidate.path, line: 1 };
}

/** Every `plugins`/`gems` entry, with the line that names it. */
function pluginsOf(plugins: unknown, gems: unknown, lineOf: (node: unknown) => number): { name: string; line: number }[] {
  const node = plugins ?? gems;
  if (!isSeq(node)) return [];
  const found: { name: string; line: number }[] = [];
  for (const item of node.items) {
    if (isScalar(item) && typeof item.value === "string") found.push({ name: item.value, line: lineOf(item) });
    else if (isMap(item)) {
      const key = item.items[0]?.key;
      if (isScalar(key) && typeof key.value === "string") found.push({ name: key.value, line: lineOf(key) });
    }
  }
  return found;
}

/** Every collection the config declares, with its output flag and permalink. */
function collectionsOf(node: unknown, lineOf: (node: unknown) => number): Map<string, Collection> {
  const found = new Map<string, Collection>();
  if (!isMap(node)) return found;
  for (const pair of node.items) {
    const key = pair.key;
    if (!isScalar(key) || typeof key.value !== "string") continue;
    const value = pair.value;
    const options = isMap(value) ? value : undefined;
    const outputNode = options?.get("output", true);
    const output = isScalar(outputNode) && outputNode.value === true;
    const permalinkNode = options?.get("permalink", true);
    const permalink =
      isScalar(permalinkNode) && typeof permalinkNode.value === "string"
        ? { template: templateOf(permalinkNode.value), line: lineOf(permalinkNode) }
        : undefined;
    found.set(key.value, {
      name: key.value,
      line: lineOf(key),
      output,
      ...(permalink === undefined ? {} : { permalink }),
    });
  }
  return found;
}
