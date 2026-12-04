import type { OfflineExportProblem, OutputFile } from "../../contracts/output.ts";
import type { Site } from "../../contracts/index.ts";
import { collectAssets } from "./assets.ts";
import { exportManifest, manifestFile, sealManifest, type OfflineExportOptions } from "./manifest.ts";
import { printDocument } from "./print.ts";

/** What an export is asked for: the selection, plus the site root an asset or font is read from. */
export interface OfflineExportInput extends OfflineExportOptions {
  /** The site root, so local assets and fonts resolve against the same tree the model was built from. */
  readonly root: string;
}

/** The files one export writes, the manifest that pins them, and every reason a file is missing. */
export interface OfflineExportResult {
  readonly files: readonly OutputFile[];
  readonly manifest: ReturnType<typeof exportManifest>;
  readonly problems: readonly OfflineExportProblem[];
}

/** The file name of the print-ready HTML document. */
export const PRINT_FILE = "print.html";

/**
 * Builds an export's files from the site model: the snapshot manifest and the print-ready HTML document in the
 * declared reading order. Nothing is written here; the caller decides where the folder lands.
 */
export async function exportOffline(site: Site, input: OfflineExportInput): Promise<OfflineExportResult> {
  const selection = exportManifest(site, input);
  const collected = await collectAssets(site, selection.pages, input.root);
  const { snapshot: _snapshot, ...body } = selection;
  const manifest = collected.problems.length === 0
    ? sealManifest({ ...body, assets: collected.assets, fonts: collected.fonts })
    : selection;
  const pages = new Map(site.pages.map((page) => [page.url, page]));
  const files: OutputFile[] = [manifestFile(site, input)];
  if (manifest.scope.formats.includes("html") || manifest.scope.formats.includes("pdf")) {
    files.push({ path: PRINT_FILE, contents: printDocument(site, manifest, pages) });
  }
  files.push(...collected.files);
  return {
    files: files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    manifest,
    problems: collected.problems,
  };
}
