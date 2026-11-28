import { resolve } from "node:path";
import type { Page, Site } from "../contracts/content.ts";
import type { Diagnostic } from "../contracts/diagnostic.ts";
import type { OutputFile } from "../contracts/output.ts";
import type { ToolIsland } from "../contracts/render.ts";
import { TOOL_CONTRACT_VERSION } from "../contracts/version.ts";
import { frontMatterSpan } from "../outputs/page-tools.ts";
import { buildToolModule, toolFolderName } from "./build-module.ts";
import { checkBudget, DEFAULT_DATA_BYTES, sizeReport } from "./budget.ts";
import { buildToolData } from "./data-files.ts";
import { readToolDeclarations, type ToolDeclaration } from "./declare.ts";
import { checkPurity } from "./purity.ts";

/** The key under `site.data` that carries each tool page's {@link ToolIsland}, by page URL, to the render stage. */
export const TOOL_ISLANDS_KEY = "tool-islands";

/** What a build of every page's tool module produced. */
export interface BuiltPageTools {
  /** The island of each page whose tool built without an error, by page URL. */
  readonly islands: ReadonlyMap<string, ToolIsland>;
  /** A hash of each such page's built tool, by page URL, for the render cache. */
  readonly hashes: ReadonlyMap<string, string>;
  /** The compiled modules and copied data files, in path order. */
  readonly files: readonly OutputFile[];
  readonly diagnostics: readonly Diagnostic[];
}

/** Compares by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The island a page hands its layout: set by the build under {@link TOOL_ISLANDS_KEY}, absent for a page with no tool. */
export function toolIslandOf(site: Site, page: Page): ToolIsland | undefined {
  const all = site.data[TOOL_ISLANDS_KEY];
  if (typeof all !== "object" || all === null) return undefined;
  const island = (all as Record<string, unknown>)[page.url];
  return island === undefined ? undefined : (island as ToolIsland);
}

/**
 * Builds the tool module of every page that declares one in its front matter: compiles it for the browser, copies its
 * data files, and checks its purity and size. A module several pages declare is built once. A tool with an error gives
 * its pages no island, so a layout never loads a module the build refused.
 */
export async function buildPageTools(site: Site, root: string): Promise<BuiltPageTools> {
  const source = resolve(root, site.config.source);
  const declared = await readToolDeclarations(site.pages, source);
  const diagnostics: Diagnostic[] = [...declared.diagnostics];
  const files = new Map<string, Uint8Array>();
  const islands = new Map<string, ToolIsland>();
  const hashes = new Map<string, string>();
  const pagesByUrl = new Map(site.pages.map((page) => [page.url, page]));

  for (const module of [...declared.byModule.keys()].sort(byCodePoint)) {
    const urls = declared.byModule.get(module)!;
    const first = pagesByUrl.get(urls[0]!)!;
    const declaration: ToolDeclaration = declared.byPage.get(first.url)!;
    const pos = frontMatterSpan(first) ?? first.source;
    const built = await buildToolModule({ root, source, module, base: site.config.base, pos });
    diagnostics.push(...built.diagnostics);
    const purity = await checkPurity({ root, sources: built.sources, network: declaration.network, allowImpure: declaration.allowImpure, pos });
    diagnostics.push(...purity);
    if (built.diagnostics.some((d) => d.severity === "error") || purity.some((d) => d.severity === "error")) continue;

    const data = await buildToolData({ source, name: built.name || toolFolderName(module), base: site.config.base, data: declaration.data, pos });
    diagnostics.push(...data.diagnostics);
    const sizes = {
      tool: built.name,
      moduleBytes: built.bytes,
      dataBytes: data.bytes,
      maxModuleBytes: declaration.maxBytes,
      maxDataBytes: DEFAULT_DATA_BYTES,
      pos,
    };
    const budget = checkBudget(sizes);
    diagnostics.push(...budget, sizeReport(sizes));
    if ([...data.diagnostics, ...budget].some((d) => d.severity === "error")) continue;

    for (const [path, text] of built.files) files.set(path, new TextEncoder().encode(text));
    for (const [path, bytes] of data.files) files.set(path, bytes);
    const island: ToolIsland = { src: built.url, data: data.map, network: declaration.network, contractVersion: TOOL_CONTRACT_VERSION };
    const hash = `${built.hash}\0${JSON.stringify(data.map)}\0${declaration.network}`;
    for (const url of urls) {
      islands.set(url, island);
      hashes.set(url, hash);
    }
  }

  return {
    islands,
    hashes,
    files: [...files].sort(([a], [b]) => byCodePoint(a, b)).map(([path, contents]) => ({ path, contents })),
    diagnostics,
  };
}
