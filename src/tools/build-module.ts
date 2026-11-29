import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { basename, dirname, extname, relative, resolve, sep } from "node:path";
import type { Diagnostic, SourcePos } from "../contracts/index.ts";
import { minifyJs, stripTypes } from "../render/islands.ts";
import { resolvePackage } from "./resolve.ts";

/** Folder under the output that tool modules go to; each tool gets a folder of its own. */
export const TOOL_DIR = "assets/tools";

/** What building a tool module needs. */
export interface BuildToolModuleOptions {
  /** Absolute site root: the folder whose `node_modules` packages resolve from. */
  readonly root: string;
  /** Absolute site source folder: relative imports must stay inside it. */
  readonly source: string;
  /** The module's path, relative to the site source, with `/` separators. */
  readonly module: string;
  /** The site's base path, `""` or `/sample`. */
  readonly base: string;
  /** Where to place diagnostics, such as the declaring page's front-matter span. */
  readonly pos?: SourcePos;
}

/** One source file of a tool's graph. */
export interface ToolSource {
  /** Absolute path of the file. */
  readonly file: string;
  /** The package the file belongs to; absent for a file of the site source. */
  readonly packageName?: string;
}

/** A built tool module: the emitted files and where the entry is served. */
export interface BuiltToolModule {
  /** The tool's folder name under {@link TOOL_DIR}. */
  readonly name: string;
  /** Output path of the entry module, relative to the output folder. */
  readonly entry: string;
  /** URL of the entry module under `base`. */
  readonly url: string;
  /** Every emitted file by output path, in path order. Empty when `diagnostics` holds an error. */
  readonly files: ReadonlyMap<string, string>;
  /** The size in bytes of every emitted module of the graph, so the budget can be measured. */
  readonly bytes: number;
  /** The absolute source files that went into the graph, in path order. */
  readonly sources: readonly ToolSource[];
  /** A hash of the emitted graph, which changes when any emitted byte changes. */
  readonly hash: string;
  readonly diagnostics: readonly Diagnostic[];
}

/** The folder name of the tool built from `module`: its path without the extension, with other characters as `-`. */
export function toolFolderName(module: string): string {
  return fileStem(module.replace(/\.[^./]+$/, "")).toLowerCase() || "tool";
}

/** The URL of an emitted tool file under `base`. */
export function toolAssetUrl(base: string, path: string): string {
  return `${base}/${path}`;
}

/** An import or export-from specifier found in minified source. */
const SPECIFIER = /(?<head>\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(?<quote>["'])(?<spec>[^"'\n]+)\k<quote>(?<close>\s*\))?(?<attr>\s*(?:with|assert)\s*\{[^}]*\})?/g;

/** Source that is written as ES modules: an `import` or `export` statement. */
const ESM_SYNTAX = /(?:^|[;}\n])\s*(?:import\s*[\w{*"'$]|export\s*[{*]|export\s+(?:default|const|let|var|function|class|async))/;

/** Markers of CommonJS source. */
const CJS_MARKERS = /\bmodule\.exports\b|\bexports\.\w|\brequire\s*\(/;

/** A short content hash for a file name. */
function hashOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 10);
}

/** A file-name stem: letters and digits, with other runs as `-`. */
function fileStem(text: string): string {
  return text.match(/[A-Za-z0-9]+/g)?.join("-") ?? "";
}

function stem(text: string): string {
  return fileStem(text) || "module";
}

/** True when `path` names a regular file. */
async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** True when `target` is `folder` or inside it. */
function within(folder: string, target: string): boolean {
  const rel = relative(folder, target);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith("/") && !/^[A-Za-z]:/.test(rel);
}

/** Where a visited file belongs: the site source, or a package folder under `node_modules`. */
interface Origin {
  readonly folder: string;
  readonly packageName: string | undefined;
}

/**
 * Builds the module graph of one tool for a browser: every file becomes its own ES module (types stripped, minified),
 * relative imports are followed inside the site source, and bare specifiers resolve from the site root's `node_modules`
 * through the package `exports` map with the `import` and `browser` conditions. Each emitted file carries a content hash in
 * its name, and every specifier is rewritten to the emitted file, so a file can be cached forever. CommonJS, `node:`
 * imports, JSON imports without an import attribute, and paths that leave the site or `node_modules` are refused, each with
 * a diagnostic that names the importing file and the specifier. No bundler is involved and nothing is inlined.
 */
export async function buildToolModule(options: BuildToolModuleOptions): Promise<BuiltToolModule> {
  const { root, source, base, pos } = options;
  const name = toolFolderName(options.module);
  const folder = `${TOOL_DIR}/${name}`;
  const diagnostics: Diagnostic[] = [];
  const files = new Map<string, string>();
  const sources = new Map<string, string | undefined>();
  const done = new Map<string, string | undefined>();
  const active = new Set<string>();
  let bytes = 0;

  const fail = (id: string, message: string, help: string): undefined => {
    diagnostics.push({ id, severity: "error", message, ...(pos === undefined ? {} : { pos }), help });
    return undefined;
  };
  const shown = (file: string): string => relative(root, file).split(sep).join("/");

  /** Emits `file` and everything it imports; returns its emitted file name, or undefined after a diagnostic. */
  async function visit(file: string, origin: Origin): Promise<string | undefined> {
    if (done.has(file)) return done.get(file);
    if (active.has(file)) return fail("tool.import-cycle", `"${shown(file)}" is part of an import cycle, which a hashed module graph cannot express.`, "Move the shared code into a file both modules import.");
    active.add(file);
    try {
      const result = await emit(file, origin);
      done.set(file, result);
      return result;
    } finally {
      active.delete(file);
    }
  }

  async function emit(file: string, origin: Origin): Promise<string | undefined> {
    const ext = extname(file);
    const prefix = origin.packageName === undefined ? "" : `${stem(origin.packageName)}-`;
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch {
      return fail("tool.import-missing", `Cannot read "${shown(file)}".`, "Check that the file exists.");
    }
    sources.set(file, origin.packageName);
    if (ext === ".json") {
      const text = raw.replace(/\r\n/g, "\n");
      const out = `${prefix}${stem(basename(file, ext))}.${hashOf(text)}.json`;
      files.set(`${folder}/${out}`, text);
      bytes += Buffer.byteLength(text);
      return out;
    }
    if (ext !== ".ts" && ext !== ".js" && ext !== ".mjs") {
      return fail("tool.import-type", `"${shown(file)}" is a ${ext || "extensionless"} file, which a tool module cannot import.`, "Import .ts, .js, or .json (with an import attribute) files only.");
    }
    let code: string;
    try {
      code = minifyJs(ext === ".ts" ? stripTypes(raw.replace(/\r\n/g, "\n"), shown(file)) : raw.replace(/\r\n/g, "\n"));
    } catch (err) {
      return fail("tool.build", `Cannot build "${shown(file)}": ${err instanceof Error ? err.message : String(err)}`, "Fix the syntax error, and use only erasable TypeScript syntax.");
    }
    if (CJS_MARKERS.test(code) && !ESM_SYNTAX.test(code)) {
      return fail("tool.import-commonjs", `"${shown(file)}" is CommonJS, which a browser module cannot load.`, "Use a package that ships ES modules.");
    }

    let rewritten = "";
    let cursor = 0;
    let failed = false;
    for (const match of code.matchAll(SPECIFIER)) {
      const groups = match.groups!;
      const spec = groups.spec!;
      const head = groups.head!;
      if (/^import\s*\(/.test(head) && groups.close === undefined) continue;
      const resolved = await resolveSpecifier(spec, file, origin);
      if (resolved === undefined) {
        failed = true;
        continue;
      }
      const attr = groups.attr ?? "";
      if (extname(resolved.file) === ".json" && !/type\s*:\s*["']json["']/.test(attr)) {
        fail("tool.import-json", `"${shown(file)}" imports JSON "${spec}" without an import attribute.`, 'Write `import data from "./data.json" with { type: "json" }`.');
        failed = true;
        continue;
      }
      const out = await visit(resolved.file, resolved.origin);
      if (out === undefined) {
        failed = true;
        continue;
      }
      const start = match.index;
      const quote = groups.quote!;
      rewritten += code.slice(cursor, start) + `${head}${quote}./${out}${quote}${groups.close ?? ""}${attr}`;
      cursor = start + match[0].length;
    }
    if (failed) return undefined;
    rewritten += code.slice(cursor);
    const out = `${prefix}${stem(basename(file, ext))}.${hashOf(rewritten)}.js`;
    files.set(`${folder}/${out}`, rewritten);
    bytes += Buffer.byteLength(rewritten);
    return out;
  }

  async function resolveSpecifier(spec: string, importer: string, origin: Origin): Promise<{ readonly file: string; readonly origin: Origin } | undefined> {
    const where = `"${shown(importer)}" imports "${spec}"`;
    if (spec.startsWith("node:") || isBuiltin(spec)) {
      return fail("tool.import-node", `${where}, a Node built-in a browser does not have.`, "Use a platform API that exists in a browser, or a package that does not need Node.");
    }
    if (spec.startsWith("http:") || spec.startsWith("https:") || spec.startsWith("data:") || spec.startsWith("//")) {
      return fail("tool.import-escape", `${where}, a URL, which a tool module cannot import.`, "Copy the code into the site source, or install it as a package.");
    }
    if (spec.startsWith("./") || spec.startsWith("../")) {
      const target = resolve(dirname(importer), spec);
      if (!within(origin.folder, target)) {
        return fail("tool.import-escape", `${where}, which leaves ${origin.packageName === undefined ? "the site source" : `the package "${origin.packageName}"`}.`, "Import files inside the site source, or a package from node_modules.");
      }
      for (const candidate of [target, `${target}.ts`, `${target}.js`]) {
        if (await isFile(candidate)) return { file: candidate, origin };
      }
      return fail("tool.import-missing", `${where}, which does not exist.`, "Check the path and the extension.");
    }
    if (spec.startsWith("/") || spec.startsWith("#")) {
      return fail("tool.import-escape", `${where}, which is not a relative path or a package name.`, "Use a relative path or a package name.");
    }
    const found = await resolvePackage(spec, dirname(importer), root);
    if ("reason" in found) return fail("tool.import-missing", `${where}, but ${found.reason}.`, "Install the package, or import a file from the site source.");
    return { file: found.file, origin: { folder: found.dir, packageName: found.name } };
  }

  const entryFile = resolve(source, options.module);
  let entryName: string | undefined;
  if (!within(source, entryFile)) fail("tool.path", `The tool module "${options.module}" leaves the site source.`, "Name a file inside the site source.");
  else entryName = await visit(entryFile, { folder: source, packageName: undefined });
  const ok = entryName !== undefined && diagnostics.length === 0;
  const sorted = new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const entry = `${folder}/${entryName ?? ""}`;
  const hash = hashOf([...sorted].map(([path, text]) => `${path}\n${text}`).join("\n\u0000\n"));
  return {
    name,
    entry,
    url: toolAssetUrl(base, entry),
    files: ok ? sorted : new Map(),
    bytes: ok ? bytes : 0,
    sources: [...sources].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([file, packageName]) => (packageName === undefined ? { file } : { file, packageName })),
    hash,
    diagnostics,
  };
}
