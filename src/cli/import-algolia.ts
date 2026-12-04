import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ALGOLIA_ARTIFACT, ALGOLIA_SOURCE, algoliaMigration } from "../import/algolia.ts";
import { formatText } from "../pipeline/diagnostics.ts";
import type { ImportIo } from "./import.ts";
import type { Diagnostic } from "../contracts/diagnostic.ts";

function readSnapshot(path: string): string {
  if (!lstatSync(path).isFile()) throw new Error("Expected a regular file.");
  return readFileSync(path, "utf8");
}

/** Resolves existing ancestors before creating directories, including when a parent is a symlink. */
function physicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === path) throw error;
    return resolve(physicalPath(parent), relative(parent, path));
  }
}

function writeArtifact(root: string, out: string, contents: string): void {
  const destination = physicalPath(resolve(out));
  const fromSource = relative(root, destination);
  if (!isAbsolute(fromSource) && fromSource !== ".." && !fromSource.startsWith(`..${sep}`)) {
    throw new Error("The destination must be outside the source directory.");
  }
  mkdirSync(destination, { recursive: true });
  const staging = mkdtempSync(join(destination, ".search-migration-"));
  try {
    const staged = join(staging, ALGOLIA_ARTIFACT);
    writeFileSync(staged, contents, { encoding: "utf8", mode: 0o644 });
    // Publish the completed file atomically and refuse to replace an existing snapshot.
    linkSync(staged, join(destination, ALGOLIA_ARTIFACT));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function runAlgoliaImport(
  root: string, io: ImportIo, out: string | undefined, previous: string | undefined,
  statusOf: (diagnostics: readonly Diagnostic[]) => number,
): number {
  const fail = (file: string, code: string, message: string): number => {
    io.error(`${file}:1:1  algolia.${code}  ${message}`);
    return 1;
  };
  let sourceRoot: string;
  let source: string;
  try {
    sourceRoot = realpathSync(resolve(root));
    source = readSnapshot(join(sourceRoot, ALGOLIA_SOURCE));
  } catch {
    return fail(ALGOLIA_SOURCE, "source", "The source directory must contain a readable regular algolia.json file.");
  }
  let baseline: string | undefined;
  if (previous !== undefined) {
    try {
      baseline = readSnapshot(resolve(previous));
    } catch {
      return fail(ALGOLIA_ARTIFACT, "previous", "The previous artifact must be a readable regular file.");
    }
  }
  const { artifact, diagnostics } = algoliaMigration(source, baseline);
  if (diagnostics.length > 0) io.error(formatText(diagnostics).trimEnd());
  const status = statusOf(diagnostics);
  if (artifact === undefined || status !== 0) return 1;
  const contents = `${JSON.stringify(artifact, null, 2)}\n`;
  if (out === undefined) io.log(contents.trimEnd());
  else {
    try {
      writeArtifact(sourceRoot, out, contents);
    } catch {
      return fail(ALGOLIA_ARTIFACT, "destination", "Use a writable directory outside the source without an existing search-migration.json.");
    }
  }
  return 0;
}
