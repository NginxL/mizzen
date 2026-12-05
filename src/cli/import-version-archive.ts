import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import type { VersionArchiveExtraFile, VersionArchivePageInput } from "../contracts/version-archive.ts";
import { previewVersionArchive } from "../versions/archive.ts";

const MARKDOWN_RE = /\.(?:mdx?|markdown)$/i;
const CONFIG_RE = /^docusaurus\.config\.(?:js|ts|mjs)$/;

async function collectFiles(root: string, current = root): Promise<string[]> {
  const entries = await readdir(current, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(current, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(root, full)));
    } else if (entry.isFile()) {
      files.push(relative(root, full).replace(/\\/g, "/"));
    }
  }
  return files;
}

export async function runVersionArchiveImport(args: readonly string[], write: (text: string) => void): Promise<number> {
  let sourceDir: string | undefined;
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("-") && sourceDir === undefined) {
      sourceDir = arg;
      continue;
    }
    if (!["--missing-equivalent", "--base", "--out", "--default"].includes(arg) || flags.has(arg)) {
      throw new Error(`unexpected argument: ${arg}`);
    }
    const value = args[++i];
    if (value === undefined || value.startsWith("-")) throw new Error(`${arg} needs a value`);
    flags.set(arg, value);
  }
  if (sourceDir === undefined) throw new Error("import version-archive needs a source directory");
  const missingEquivalentUrl = flags.get("--missing-equivalent") ?? "/";
  const base = flags.get("--base");
  const defaultVersion = flags.get("--default");

  const allFiles = await collectFiles(sourceDir);
  const versionsFile = allFiles.includes("versions.json") ? "versions.json" : undefined;
  const versionsText = versionsFile === undefined ? undefined : await readFile(join(sourceDir, versionsFile), "utf8");
  const configFile = allFiles.find((f) => CONFIG_RE.test(f));
  const configText = configFile === undefined ? undefined : await readFile(join(sourceDir, configFile), "utf8");

  const pages: VersionArchivePageInput[] = [];
  const extraFiles: VersionArchiveExtraFile[] = [];
  for (const file of allFiles) {
    if (file === versionsFile || file === configFile) continue;
    if (MARKDOWN_RE.test(file)) {
      pages.push({ file });
    } else if (file.startsWith("versioned_sidebars/")) {
      extraFiles.push({ file });
    }
  }

  const result = previewVersionArchive({
    ...(versionsFile === undefined ? {} : { versionsFile }),
    ...(versionsText === undefined ? {} : { versionsText }),
    ...(configFile === undefined ? {} : { configFile }),
    ...(configText === undefined ? {} : { configText }),
    ...(defaultVersion === undefined ? {} : { defaultVersion }),
    ...(base === undefined ? {} : { base }),
    missingEquivalentUrl,
    pages,
    extraFiles,
  });

  write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.diagnostics.some((d) => d.severity === "error")) return 1;

  const outDir = flags.get("--out");
  if (outDir !== undefined) {
    for (const file of [result.versionsYml, result.archiveManifest]) {
      const target = join(outDir, file.path);
      if (existsSync(target)) throw new Error(`refusing to overwrite existing file: ${target}`);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.contents, { flag: "wx" });
    }
  }
  return 0;
}
