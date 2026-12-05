/**
 * The importer `mizzen import astro` selects: an Astro content collections site. Markdown entries under
 * `src/content/<collection>/` become pages at `<collection>/<entry>.md` with `draft: true` mapped to
 * `published: false`; data collections merge into `_data/<collection>.yml` and are declared in `mizzen.yml`; static
 * files under `src/content/` are copied; and every file outside `src/content/` or in an undeclared folder is reported.
 */
import { basename, extname } from "node:path";
import { stringify } from "yaml";
import type { Diagnostic } from "../../contracts/index.ts";
import type { ImportedAsset, ImportedConfig, ImportedOutput, ImportedPage, ImportFile, Importer } from "../contract.ts";
import { ASSET_EXTENSIONS } from "../plain.ts";
import { ASTRO_COLLECTIONS_CONFIG_FILES, ASTRO_CONTENT_ROOT, readAstroCollectionsOf } from "./collections.ts";

const CONTENT_EXT = /\.(?:md|mdx|mdoc)$/i;
const DATA_EXT = /\.(?:json|ya?ml)$/i;

/** Compares by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Converts an Astro Markdown entry: maps `draft: true` to `published: false` and normalizes LF endings. */
function convertAstroPage(text: string, draft: boolean): string {
  const normalized = text.replace(/\r\n/g, "\n");
  const withNewline = normalized.endsWith("\n") ? normalized : `${normalized}\n`;
  if (!draft) return withNewline;
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(withNewline);
  if (match === null) return withNewline;
  const frontMatter = match[1]!.replace(/^draft:\s*true\s*$/m, "published: false");
  return `---\n${frontMatter}\n---${withNewline.slice(match[0].length - (match[0].endsWith("\n") ? 1 : 0))}`;
}

export const astroImporter: Importer = {
  name: "astro",
  description: "an Astro content collections site",
  import(source) {
    const contentPrefix = `${ASTRO_CONTENT_ROOT}/`;
    const configFile = ASTRO_COLLECTIONS_CONFIG_FILES.find((candidate) => source.files.includes(candidate));
    const readPaths = source.files.filter(
      (path) => path === configFile || (path.startsWith(contentPrefix) && (CONTENT_EXT.test(path) || DATA_EXT.test(path))),
    );
    const parsed = readAstroCollectionsOf(readPaths.map((path) => ({ path, text: source.read(path) })));
    const title = basename(source.root);
    const baseConfig = `title: ${JSON.stringify(title)}\n`;
    const diagnostics: Diagnostic[] = [...parsed.diagnostics];
    if (parsed.site === undefined) {
      return { files: [], pages: [], assets: [], config: { contents: baseConfig }, diagnostics };
    }

    const declared = new Map(parsed.site.collections.map((collection) => [collection.name, collection]));
    const recordBySource = new Map(parsed.site.records.map((record) => [record.source, record]));
    const outputs: ImportedOutput[] = [];
    const collectionsConfig: Record<string, { readonly source: string; readonly id: string }> = {};
    for (const collection of parsed.site.collections) {
      if (collection.kind !== "data") continue;
      const items = parsed.site.records
        .filter((record) => record.collection === collection.name)
        .sort((a, b) => byCodePoint(a.id, b.id))
        .map((record) => ({ id: record.id, ...record.fields }));
      if (items.length === 0) continue;
      const destination = `_data/${collection.name}.yml`;
      outputs.push({ destination, contents: stringify(items) });
      collectionsConfig[collection.name] = { source: destination, id: "id" };
    }

    const config: ImportedConfig = {
      contents:
        Object.keys(collectionsConfig).length === 0
          ? baseConfig
          : `${baseConfig}${stringify({ collections: collectionsConfig })}`,
    };

    const files: ImportFile[] = [];
    const pages: ImportedPage[] = [];
    const assets: ImportedAsset[] = [];

    for (const path of source.files) {
      if (path === configFile) {
        files.push({ path, kind: "config" });
        continue;
      }
      if (!path.startsWith(contentPrefix)) {
        files.push({ path, kind: "unsupported", reason: "outside the Astro content folder" });
        continue;
      }
      const relative = path.slice(contentPrefix.length);
      const slash = relative.indexOf("/");
      if (slash === -1) {
        files.push({ path, kind: "unsupported", reason: "outside a declared collection folder" });
        continue;
      }
      const folder = relative.slice(0, slash);
      const collection = declared.get(folder);
      if (collection === undefined) {
        files.push({ path, kind: "unsupported", reason: "its folder is not in the config's collections" });
        continue;
      }
      if (CONTENT_EXT.test(path)) {
        const record = recordBySource.get(path);
        if (record === undefined) {
          files.push({ path, kind: "unsupported", reason: "no record was read; see the diagnostic" });
          continue;
        }
        if (/\.mdx$/i.test(path)) {
          diagnostics.push({
            id: "astro.mdx",
            severity: "warning",
            message: "copied as Markdown; its JSX components need a person to convert them",
            pos: { file: path, line: 1, column: 1, endLine: 1, endColumn: 1 },
          });
        }
        files.push({ path, kind: "content" });
        pages.push({
          source: path,
          destination: relative.replace(/\.(?:mdx|mdoc)$/i, ".md"),
          contents: convertAstroPage(source.read(path), record.draft),
        });
        continue;
      }
      if (DATA_EXT.test(path)) {
        const record = recordBySource.get(path);
        files.push({
          path,
          kind: "unsupported",
          reason: record === undefined ? "no record was read; see the diagnostic" : `merged into _data/${collection.name}.yml`,
        });
        continue;
      }
      if (ASSET_EXTENSIONS.has(extname(path).toLowerCase())) {
        files.push({ path, kind: "asset" });
        assets.push({ source: path, destination: relative });
        continue;
      }
      files.push({ path, kind: "unsupported", reason: "not a content entry, data entry, or static file" });
    }

    return {
      files,
      pages,
      assets,
      config,
      ...(outputs.length === 0 ? {} : { outputs }),
      diagnostics,
    };
  },
};
