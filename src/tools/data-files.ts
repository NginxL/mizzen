import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import type { Diagnostic, SourcePos } from "../contracts/index.ts";
import { TOOL_DIR, toolAssetUrl } from "./build-module.ts";

/** What copying a tool's data files needs. */
export interface BuildToolDataOptions {
  /** Absolute site source folder; the declared names are relative to it. */
  readonly source: string;
  /** The tool's folder name under {@link TOOL_DIR}. */
  readonly name: string;
  /** The site's base path, `""` or `/sample`. */
  readonly base: string;
  /** The declared data file names, relative to the site source, as `readToolDeclaration` resolved them. */
  readonly data: readonly string[];
  readonly pos?: SourcePos;
}

/** The copied data files of one tool. */
export interface BuiltToolData {
  /** Output path to the file's exact bytes, in path order. */
  readonly files: ReadonlyMap<string, Uint8Array>;
  /** The declared name to the file's URL under `base`, in name order: what `ToolContext.data(name)` reads through. */
  readonly map: Readonly<Record<string, string>>;
  /** Total bytes of the data files. */
  readonly bytes: number;
  readonly diagnostics: readonly Diagnostic[];
}

/** A file-name stem: letters, digits, dots, and dashes, with other runs as `-`. */
function stem(text: string): string {
  return text.replace(/[^A-Za-z0-9.]+/g, "-").replace(/^-+|-+$/g, "") || "data";
}

/**
 * Copies each declared data file byte for byte under the tool's folder, with a content hash in the name, and returns the
 * map from the declared name to the hashed URL. Nothing is compressed, parsed, or changed. The files are not counted
 * against the module budget; {@link checkBudget} measures them against their own limit.
 */
export async function buildToolData(options: BuildToolDataOptions): Promise<BuiltToolData> {
  const files = new Map<string, Uint8Array>();
  const urls = new Map<string, string>();
  const diagnostics: Diagnostic[] = [];
  let bytes = 0;
  for (const declared of [...new Set(options.data)].sort()) {
    let contents: Uint8Array;
    try {
      contents = new Uint8Array(await readFile(resolve(options.source, declared)));
    } catch {
      diagnostics.push({ id: "tool.data-missing", severity: "error", message: `The data file "${declared}" cannot be read.`, ...(options.pos === undefined ? {} : { pos: options.pos }), help: "Check that the file exists." });
      continue;
    }
    const hash = createHash("sha256").update(contents).digest("hex").slice(0, 10);
    const ext = extname(declared);
    const path = `${TOOL_DIR}/${options.name}/data/${stem(basename(declared, ext))}.${hash}${ext.toLowerCase()}`;
    files.set(path, contents);
    urls.set(declared, toolAssetUrl(options.base, path));
    bytes += contents.byteLength;
  }
  return {
    files: new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    map: Object.fromEntries(urls),
    bytes,
    diagnostics,
  };
}
