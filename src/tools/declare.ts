import { stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import type { Page } from "../contracts/content.ts";
import type { Diagnostic } from "../contracts/diagnostic.ts";
import { frontMatterSpan, isInside } from "../outputs/page-tools.ts";
import { DEFAULT_MODULE_BYTES } from "./budget.ts";

export { DEFAULT_MODULE_BYTES };

/** A page's `tool:` object, resolved: every path is relative to the site source, with `/` separators. */
export interface ToolDeclaration {
  /** The module's path. */
  readonly module: string;
  /** The declared data files, in the order written, without repeats. */
  readonly data: readonly string[];
  /** True when the module may use `fetch`. */
  readonly network: boolean;
  /** The byte budget of the minified module graph. */
  readonly maxBytes: number;
  /** Packages the purity check skips, each with the reason it is safe, by package name in code-point order. */
  readonly allowImpure: Readonly<Record<string, string>>;
}

/** What reading the `tool:` key of one page found. */
export interface ToolDeclarationResult {
  /** Absent for a page without `tool`, for the string form (which only copies a file), and for an invalid object. */
  readonly declaration?: ToolDeclaration;
  readonly diagnostics: readonly Diagnostic[];
}

const KEYS = new Set(["module", "data", "network", "maxBytes", "allowImpure"]);

/** A source-relative path from front matter: trimmed, no leading `/`, `/` separators; `undefined` when empty or not a string. */
function pathOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const path = value.trim().replace(/^\/+/, "").split("\\").join("/");
  return path === "" ? undefined : path;
}

/** True for a plain mapping. */
function isMapping(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when `path` names a regular file. */
async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Reads the object form of `tool:` on one page. `source` is the absolute site source folder. A path is checked
 * lexically for escaping the source before the file system is asked about it, so nothing outside the source is read.
 * Nothing is built or copied here; the diagnostics sit at the page's front-matter span, as `page-tools` places its own.
 */
export async function readToolDeclaration(page: Page, source: string): Promise<ToolDeclarationResult> {
  const value = page.frontMatter.tool;
  if (!isMapping(value)) return { diagnostics: [] };
  const pos = frontMatterSpan(page) ?? page.source;
  const diagnostics: Diagnostic[] = [];
  const invalid = (message: string, help: string): void => {
    diagnostics.push({ id: "tool.invalid", severity: "error", message, pos, help });
  };

  for (const key of Object.keys(value).sort()) {
    if (!KEYS.has(key)) invalid(`The page tool has an unknown key "${key}".`, "Use `module`, `data`, `network`, `maxBytes`, and `allowImpure`.");
  }

  const modulePath = pathOf(value.module);
  if (value.module === undefined) invalid("The page tool has no `module`.", "Name the module, such as `module: tool/tool.ts`.");
  else if (modulePath === undefined) invalid("The page tool's `module` must be a path.", "Write `module: tool/tool.ts`.");
  else if (!/\.(ts|js)$/.test(modulePath)) invalid(`The page tool's module "${modulePath}" must be a .ts or .js file.`, "Name a `.ts` or `.js` file.");

  const data: string[] = [];
  if (value.data !== undefined) {
    if (!Array.isArray(value.data)) invalid("The page tool's `data` must be a list of paths.", "Write `data: [tool/rules.json]`.");
    else {
      for (const entry of value.data) {
        const path = pathOf(entry);
        if (path === undefined) invalid("Each entry of the page tool's `data` must be a path.", "Write `data: [tool/rules.json]`.");
        else if (!data.includes(path)) data.push(path);
      }
    }
  }

  if (value.network !== undefined && typeof value.network !== "boolean") invalid("The page tool's `network` must be true or false.", "Write `network: true`, or leave it out.");
  const maxBytes = value.maxBytes;
  if (maxBytes !== undefined && !(typeof maxBytes === "number" && Number.isSafeInteger(maxBytes) && maxBytes > 0)) {
    invalid("The page tool's `maxBytes` must be a positive whole number of bytes.", "Write `maxBytes: 131072`, or leave it out.");
  }
  const allowImpure: Record<string, string> = {};
  if (value.allowImpure !== undefined) {
    if (!isMapping(value.allowImpure)) invalid("The page tool's `allowImpure` must map a package name to a reason.", 'Write `allowImpure: { some-package: "Only used by a helper run never reaches" }`.');
    else {
      for (const key of Object.keys(value.allowImpure).sort()) {
        const reason = value.allowImpure[key];
        if (typeof reason !== "string" || reason.trim() === "") invalid(`The reason for allowing package "${key}" must be a non-empty sentence.`, "Say why the package's use of the DOM or `fetch` is not reachable from `run`.");
        else allowImpure[key] = reason.trim();
      }
    }
  }
  if (diagnostics.length > 0) return { diagnostics };

  const moduleName = modulePath!;
  const inside = (path: string): string | undefined => {
    const rel = relative(source, resolve(source, path));
    return isInside(rel) ? rel.split(sep).join("/") : undefined;
  };
  const moduleRel = inside(moduleName);
  if (moduleRel === undefined) {
    diagnostics.push({ id: "tool.path", severity: "error", message: `The page tool's module "${moduleName}" leaves the site source.`, pos, help: "Name a file inside the site source, such as `tool/tool.ts`." });
  } else if (!(await isFile(resolve(source, moduleRel)))) {
    diagnostics.push({ id: "tool.module-missing", severity: "error", message: `The page tool's module "${moduleName}" is missing.`, pos, help: "Add the file, or fix `module` in the page's front matter." });
  }
  const dataRel: string[] = [];
  for (const path of data) {
    const rel = inside(path);
    if (rel === undefined) {
      diagnostics.push({ id: "tool.path", severity: "error", message: `The page tool's data file "${path}" leaves the site source.`, pos, help: "Name a file inside the site source." });
    } else if (!(await isFile(resolve(source, rel)))) {
      diagnostics.push({ id: "tool.data-missing", severity: "error", message: `The page tool's data file "${path}" is missing.`, pos, help: "Add the file, or remove it from `data`." });
    } else if (!dataRel.includes(rel)) dataRel.push(rel);
  }
  if (diagnostics.length > 0 || moduleRel === undefined) return { diagnostics };

  return {
    declaration: {
      module: moduleRel,
      data: dataRel,
      network: value.network === true,
      maxBytes: typeof maxBytes === "number" ? maxBytes : DEFAULT_MODULE_BYTES,
      allowImpure,
    },
    diagnostics,
  };
}

/** What reading every page's `tool:` key found. */
export interface ToolDeclarations {
  /** The resolved declaration of each page that has a valid object form, by page URL. */
  readonly byPage: ReadonlyMap<string, ToolDeclaration>;
  /** The pages that declare each module, by module path in code-point order, so a shared module is built once. */
  readonly byModule: ReadonlyMap<string, readonly string[]>;
  readonly diagnostics: readonly Diagnostic[];
}

/** Reads the `tool:` object of every page, in page order. */
export async function readToolDeclarations(pages: readonly Page[], source: string): Promise<ToolDeclarations> {
  const byPage = new Map<string, ToolDeclaration>();
  const modules = new Map<string, string[]>();
  const diagnostics: Diagnostic[] = [];
  for (const page of pages) {
    const result = await readToolDeclaration(page, source);
    diagnostics.push(...result.diagnostics);
    if (result.declaration === undefined) continue;
    byPage.set(page.url, result.declaration);
    const urls = modules.get(result.declaration.module);
    if (urls === undefined) modules.set(result.declaration.module, [page.url]);
    else urls.push(page.url);
  }
  const byModule = new Map([...modules.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { byPage, byModule, diagnostics };
}
