import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { OfflineExportFormat } from "../contracts/output.ts";
import { buildModel } from "../model/build.ts";
import { formatText } from "../pipeline/diagnostics.ts";
import { exportOffline } from "../outputs/offline/export.ts";

/** What `mizzen export` asks for. */
export interface ExportCommandOptions {
  /** The site root. */
  readonly root: string;
  /** The folder the bundle is written to. */
  readonly out: string;
  /** The formats to write. */
  readonly formats: readonly OfflineExportFormat[];
  /** Audiences the export may contain. */
  readonly audience?: readonly string[];
  /** The one page language to export. */
  readonly locale?: string;
  /** The reference date the model is built at. */
  readonly asOf?: string;
  /** The most pages the export may contain. */
  readonly maxPages?: number;
  /** The largest single asset or font, in bytes. */
  readonly maxAssetBytes?: number;
}

/** What a command prints. */
export interface ExportCommandIo {
  readonly log: (message: string) => void;
  readonly error: (message: string) => void;
}

/** Writes files into a fresh folder and swaps it in only when every file is written, so no partial bundle is left. */
async function writeBundle(out: string, files: readonly { path: string; contents: string | Uint8Array }[]): Promise<void> {
  const parent = dirname(out);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, ".mizzen-export-"));
  try {
    for (const file of files) {
      const path = resolve(staging, file.path);
      if (!path.startsWith(staging + sep)) throw new Error(`export path "${file.path}" leaves the output folder`);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, file.contents);
    }
    await rm(out, { recursive: true, force: true });
    await rename(staging, out);
  } catch (err) {
    await rm(staging, { recursive: true, force: true });
    throw err;
  }
}

/** Runs one offline export: builds the model, reports its diagnostics, and writes the bundle when it has no errors. */
export async function runExport(options: ExportCommandOptions, io: ExportCommandIo): Promise<number> {
  const model = await buildModel(options.root, {
    ...(options.audience === undefined ? {} : { audience: options.audience }),
    ...(options.asOf === undefined ? {} : { asOf: options.asOf }),
  });
  if (model.diagnostics.length > 0) io.error(formatText(model.diagnostics).replace(/\n$/, ""));
  if (model.diagnostics.some((diagnostic) => diagnostic.severity === "error")) return 1;

  const result = await exportOffline(model.site, {
    root: options.root,
    formats: options.formats,
    ...(options.audience === undefined ? {} : { audience: options.audience }),
    ...(options.locale === undefined ? {} : { locale: options.locale }),
    ...(options.asOf === undefined ? {} : { asOf: options.asOf }),
    ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
    ...(options.maxAssetBytes === undefined ? {} : { maxAssetBytes: options.maxAssetBytes }),
  });
  if (result.problems.length > 0) {
    for (const problem of result.problems) io.error(`mizzen: ${problem.code}  ${problem.message}`);
    return 1;
  }
  await writeBundle(resolve(options.out), result.files);
  io.log(
    `${result.manifest.pages.length} pages, snapshot ${result.manifest.snapshot.slice(0, 12)}, written to ${resolve(options.out)}`,
  );
  return 0;
}
