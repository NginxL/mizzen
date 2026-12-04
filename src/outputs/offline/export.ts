import type {
  OfflineExportDocument,
  OfflineExportProblem,
  OfflineExportReceipt,
  OutputFile,
} from "../../contracts/output.ts";
import type { Site } from "../../contracts/index.ts";
import { collectAssets } from "./assets.ts";
import { bundleFiles } from "./bundle.ts";
import { digest } from "./canonical.ts";
import { exportManifest, manifestFile, sealManifest, type OfflineExportOptions } from "./manifest.ts";
import { PDF_RENDERER, renderPdf } from "./pdf.ts";
import { printDocument } from "./print.ts";

/** What an export is asked for: the selection, plus the site root an asset or font is read from. */
export interface OfflineExportInput extends OfflineExportOptions {
  /** The site root, so local assets and fonts resolve against the same tree the model was built from. */
  readonly root: string;
  /** The most pages one export may contain; a larger selection is refused instead of partly written. */
  readonly maxPages?: number;
  /** The largest single asset or font, in bytes. */
  readonly maxAssetBytes?: number;
  /** The most bytes every asset and font may add up to. */
  readonly maxTotalBytes?: number;
  /** How many pages are processed at a time; the output is the same for every size. */
  readonly chunkSize?: number;
}

/** The files one export writes, the manifest that pins them, and every reason a file is missing. */
export interface OfflineExportResult {
  readonly files: readonly OutputFile[];
  readonly manifest: ReturnType<typeof exportManifest>;
  readonly problems: readonly OfflineExportProblem[];
  /** True when no problem stopped the export; a partial result is never a successful artifact. */
  readonly complete: boolean;
}

/** The file name of the print-ready HTML document. */
export const PRINT_FILE = "print.html";

/** The file name of the PDF. */
export const PDF_FILE = "book.pdf";

/** The file name of the export receipt. */
export const RECEIPT_FILE = "offline-export-receipt.json";

/** One written file's document record. */
function documentOf(path: string, contents: string | Uint8Array): OfflineExportDocument {
  return { path, sha256: digest(contents), bytes: typeof contents === "string" ? Buffer.byteLength(contents) : contents.byteLength };
}

/**
 * Builds an export's files from the site model: the snapshot manifest and the print-ready HTML document in the
 * declared reading order. Nothing is written here; the caller decides where the folder lands.
 */
export async function exportOffline(site: Site, input: OfflineExportInput): Promise<OfflineExportResult> {
  const selection = exportManifest(site, input);
  const problems: OfflineExportProblem[] = [];
  if (input.maxPages !== undefined && selection.pages.length > input.maxPages) {
    problems.push({
      code: "export.page-budget",
      message: `The export has ${selection.pages.length} pages, over the ${input.maxPages}-page limit.`,
    });
  }
  const collected = await collectAssets(site, selection.pages, input.root, {
    ...(input.maxAssetBytes === undefined ? {} : { maxAssetBytes: input.maxAssetBytes }),
    ...(input.maxTotalBytes === undefined ? {} : { maxTotalBytes: input.maxTotalBytes }),
    ...(input.chunkSize === undefined ? {} : { batchSize: input.chunkSize }),
  });
  problems.push(...collected.problems);
  if (problems.length > 0) return { files: [], manifest: selection, problems, complete: false };
  const { snapshot: _snapshot, ...body } = selection;
  const manifest = sealManifest({ ...body, assets: collected.assets, fonts: collected.fonts });
  const pages = new Map(site.pages.map((page) => [page.url, page]));
  const print = printDocument(site, manifest, pages);
  const files: OutputFile[] = [manifestFile(site, input), { path: PRINT_FILE, contents: print }];
  const pdf =
    manifest.scope.formats.includes("pdf")
      ? renderPdf(site, manifest, print)
      : undefined;
  if (pdf !== undefined) files.push({ path: PDF_FILE, contents: pdf });
  const receipt: OfflineExportReceipt = {
    version: 1,
    manifest: manifest.snapshot,
    print: documentOf(PRINT_FILE, print),
    ...(pdf === undefined
      ? {}
      : { pdf: { ...documentOf(PDF_FILE, pdf), renderer: PDF_RENDERER, html: documentOf(PRINT_FILE, print) } }),
    complete: true,
    problems: [],
  };
  files.push({ path: RECEIPT_FILE, contents: `${JSON.stringify(receipt, null, 2)}\n` });
  if (manifest.scope.formats.includes("html")) files.push(...bundleFiles(site, manifest, input.chunkSize));
  files.push(...collected.files);
  return {
    files: files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    manifest,
    problems: [],
    complete: true,
  };
}
