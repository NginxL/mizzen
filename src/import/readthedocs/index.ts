/**
 * The importer `mizzen import readthedocs` selects: a Read the Docs project. `.readthedocs.yaml` names the Sphinx docs
 * folder and builder; Markdown pages under it keep their path, a gettext catalog under `locale/<code>/LC_MESSAGES`
 * becomes that page's translation, and every hosting setting Mizzen cannot carry is reported at its line.
 */
import { basename, extname } from "node:path";
import { stringify } from "yaml";
import type { Diagnostic } from "../../contracts/index.ts";
import type { ImportBlock, ImportedAsset, ImportedConfig, ImportedPage, ImportFile, Importer, ImportUrls } from "../contract.ts";
import { ASSET_EXTENSIONS } from "../plain.ts";
import { READTHEDOCS_CONFIG_FILES, readTheDocsConfigurationOf } from "./config.ts";

/** A position at one line of a source file. */
function at(file: string, line: number): { file: string; line: number; column: number; endLine: number; endColumn: number } {
  return { file, line, column: 1, endLine: line, endColumn: 1 };
}

/** Compares by code point, never by locale, so two runs order the same. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A gettext catalog's language and page, or `undefined` when the path is not `locale/<code>/LC_MESSAGES/<page>.po`. */
function catalogOf(relative: string): { code: string; name: string } | undefined {
  const match = /^locale\/([^/]+)\/LC_MESSAGES\/(.+)\.po$/.exec(relative);
  if (match === null) return undefined;
  const [, code, name] = match;
  if (!/^[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*$/.test(code!) || name!.split("/").includes("..")) return undefined;
  return { code: code!, name: name! };
}

/** One catalog message: the source text, its translation, and the lines that write them. */
interface Message {
  readonly msgid: string;
  readonly msgstr: string;
  /** 1-based line of `msgid`. */
  readonly line: number;
  /** 1-based line of `msgstr`. */
  readonly msgstrLine: number;
}

/** Decodes the escapes a quoted gettext string uses. */
function unescape(text: string): string {
  return text.replace(/\\(.)/g, (_, escaped: string) => {
    if (escaped === "n") return "\n";
    if (escaped === "t") return "\t";
    return escaped;
  });
}

/** A quoted gettext string on its own line, decoded, or `undefined` for any other line. */
function quoted(line: string): string | undefined {
  const match = /^"((?:[^"\\]|\\.)*)"$/.exec(line);
  return match === null ? undefined : unescape(match[1]!);
}

/** Every `msgid`/`msgstr` pair in a gettext catalog, in file order. The header and an obsolete entry are skipped. */
export function parseCatalog(text: string): Message[] {
  /** One catalog entry being read; `id` and `str` are absent until the file writes them. */
  interface Entry {
    id?: string;
    str?: string;
    line: number;
    strLine: number;
    field: "id" | "str" | undefined;
  }
  const messages: Message[] = [];
  let current: Entry | undefined;
  const begin = (line: number): Entry => ({ line, strLine: line, field: undefined });
  const flush = (): void => {
    if (current?.id !== undefined && current.id !== "" && current.str !== undefined) {
      messages.push({ msgid: current.id, msgstr: current.str, line: current.line, msgstrLine: current.strLine });
    }
    current = undefined;
  };
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    const number = index + 1;
    if (line === "") {
      flush();
      continue;
    }
    if (line.startsWith("#")) continue;
    if (line.startsWith("msgctxt ")) {
      flush();
      current = begin(number);
      continue;
    }
    current ??= begin(number);
    const entry = current;
    const id = /^msgid "((?:[^"\\]|\\.)*)"$/.exec(line);
    if (id !== null) {
      entry.id = unescape(id[1]!);
      entry.line = number;
      entry.field = "id";
      continue;
    }
    const str = /^msgstr "((?:[^"\\]|\\.)*)"$/.exec(line);
    if (str !== null) {
      entry.str = unescape(str[1]!);
      entry.strLine = number;
      entry.field = "str";
      continue;
    }
    const continuation = quoted(line);
    if (continuation !== undefined) {
      if (entry.field === "id") entry.id = `${entry.id ?? ""}${continuation}`;
      else if (entry.field === "str") entry.str = `${entry.str ?? ""}${continuation}`;
    }
  }
  flush();
  return messages;
}

/** Splits a page into its front matter text, when it has one, and its body. */
function split(contents: string): { front: string | undefined; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(contents);
  return match === null ? { front: undefined, body: contents } : { front: match[1], body: contents.slice(match[0].length) };
}

/**
 * The translated page: the front matter gains `lang` and `translation_key`, every non-empty `msgstr` replaces its
 * `msgid` in the body, and an empty `msgstr` leaves the source text with an approximate block at its catalog line.
 */
function translated(contents: string, catalog: readonly Message[], code: string, key: string): { contents: string; blocks: ImportBlock[] } {
  const { front, body } = split(contents);
  const blocks: ImportBlock[] = [];
  let text = body;
  for (const message of [...catalog].sort((a, b) => b.msgid.length - a.msgid.length || a.line - b.line)) {
    if (message.msgstr === "") {
      blocks.push({ line: message.msgstrLine, status: "approximate", note: "untranslated message; the source text stays" });
      continue;
    }
    text = text.split(message.msgid).join(message.msgstr);
  }
  blocks.sort((a, b) => a.line - b.line);
  const keys = [`lang: ${JSON.stringify(code)}`, `translation_key: ${JSON.stringify(key)}`].join("\n");
  const head = front === undefined ? `---\n${keys}\n---\n` : `---\n${front}\n${keys}\n---\n`;
  return { contents: `${head}${text}`, blocks };
}

export const readthedocsImporter: Importer = {
  name: "readthedocs",
  description: "a Read the Docs project",
  import(source) {
    const fallback: ImportedConfig = { contents: `title: ${JSON.stringify(basename(source.root))}\n` };
    const configFile = READTHEDOCS_CONFIG_FILES.find((name) => source.files.includes(name));
    if (configFile === undefined) {
      const diagnostics: Diagnostic[] = [
        {
          id: "readthedocs.config-missing",
          severity: "error",
          message: "the source holds no .readthedocs.yaml, .readthedocs.yml, or readthedocs.yaml.",
          pos: at(READTHEDOCS_CONFIG_FILES[0], 1),
        },
      ];
      return { files: [], pages: [], assets: [], config: fallback, diagnostics };
    }

    const parsed = readTheDocsConfigurationOf(configFile, source.read(configFile));
    const config = parsed.config;
    if (config === undefined) {
      return {
        files: [{ path: configFile, kind: "config" }],
        pages: [],
        assets: [],
        config: fallback,
        diagnostics: parsed.diagnostics,
      };
    }

    const diagnostics: Diagnostic[] = [...parsed.diagnostics];
    const files: ImportFile[] = [{ path: configFile, kind: "config" }];
    const pages: ImportedPage[] = [];
    const assets: ImportedAsset[] = [];
    const destinations = new Map<string, string>();
    const catalogs: { path: string; code: string; name: string }[] = [];
    const prefix = config.docsRoot === "" ? "" : `${config.docsRoot}/`;

    if (config.docsRoot !== "" && !source.files.some((path) => path.startsWith(prefix))) {
      const line = config.settings.find((setting) => setting.key === "sphinx.configuration")?.line ?? 1;
      diagnostics.push({
        id: "readthedocs.docs-root",
        severity: "error",
        message: `docs folder \`${config.docsRoot}\` is not a folder inside the source.`,
        pos: at(configFile, line),
      });
    }

    for (const path of source.files) {
      if (path === configFile) continue;
      if (config.docsRoot !== "" && !path.startsWith(prefix)) {
        files.push({ path, kind: "unsupported", reason: "outside the Sphinx docs folder" });
        continue;
      }
      const relative = path.slice(prefix.length);
      const catalog = catalogOf(relative);
      if (/\.md$/i.test(relative)) {
        files.push({ path, kind: "content" });
        destinations.set(path, relative);
        pages.push({ source: path, destination: relative, contents: source.read(path) });
      } else if (catalog !== undefined) {
        const page = `${prefix}${catalog.name}.md`;
        if (!source.files.includes(page)) {
          files.push({ path, kind: "unsupported", reason: `no Markdown page at \`${catalog.name}.md\` for this catalog` });
          continue;
        }
        files.push({ path, kind: "content" });
        catalogs.push({ path, ...catalog });
      } else if (/\.po$/i.test(relative)) {
        files.push({ path, kind: "unsupported", reason: "not a gettext catalog under locale/<code>/LC_MESSAGES" });
      } else if (ASSET_EXTENSIONS.has(extname(relative).toLowerCase())) {
        files.push({ path, kind: "asset" });
        assets.push({ source: path, destination: relative });
      } else {
        files.push({ path, kind: "unsupported", reason: "not a Markdown page, a gettext catalog, or a static file" });
      }
    }

    for (const catalog of catalogs) {
      const page = `${prefix}${catalog.name}.md`;
      const destination = `${catalog.code}/${catalog.name}.md`;
      const result = translated(source.read(page), parseCatalog(source.read(catalog.path)), catalog.code, `${catalog.name}.md`);
      pages.push({
        source: catalog.path,
        destination,
        contents: result.contents,
        ...(result.blocks.length === 0 ? {} : { blocks: result.blocks }),
      });
    }

    const languages = [...new Set(catalogs.map((catalog) => catalog.code))]
      .sort(byCodePoint)
      .map((code) => ({ code, name: code, prefix: `/${code}` }));
    const contents =
      languages.length === 0 ? fallback.contents : stringify({ title: basename(source.root), languages });
    const urls: ImportUrls = config.builder === "html" ? "files" : "pretty";
    return {
      files,
      pages,
      assets,
      config: { source: configFile, contents },
      ...(urls === "files" ? { urls } : {}),
      diagnostics,
    };
  },
};
