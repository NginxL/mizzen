/**
 * The importer `mizzen import hugo` selects: a Hugo site. The configuration names the content and static folders;
 * Markdown pages under the content folder keep their path (a section's `_index.md` becomes `index.md`), a page-bundle
 * resource is copied beside its page, every static file lands at the site root it is served from, and the rest of the
 * source is reported at its path with a reason. The import reads only the folder and never the network.
 */
import { basename, extname } from "node:path";
import type { Diagnostic, SourcePos } from "../../contracts/index.ts";
import type { ImportedAsset, ImportedConfig, ImportedPage, ImportFile, Importer } from "../contract.ts";
import { ASSET_EXTENSIONS } from "../plain.ts";
import { HUGO_CONFIG_FILES, readHugoConfigurationOf } from "./config.ts";
import { convertHugoPage } from "./page.ts";

/** Why a Hugo folder is not input to the migration. */
const OTHER_FOLDERS: Readonly<Record<string, string>> = {
  archetypes: "Hugo archetypes are not content; create the page instead",
  assets: "the Hugo asset pipeline is not static content; the import copies the static folder only",
  data: "Hugo data files are not content",
  i18n: "Hugo translation files are not content; Mizzen reads each page's `lang`",
  layouts: "a Hugo layout; the Lateen theme owns layouts",
  resources: "Hugo build resources are not input",
  themes: "a Hugo theme; Mizzen renders with the Lateen theme",
};

/** One position at a line of the source. */
function at(file: string, line: number): SourcePos {
  return { file, line, column: 1, endLine: line, endColumn: 1 };
}

/** True when `path` is strictly below `folder`. */
function under(path: string, folder: string): boolean {
  return folder !== "" && path.startsWith(`${folder}/`);
}

/** The reason a top-level folder is not content, or `undefined` when it is not a known Hugo folder. */
function reasonOf(path: string): string | undefined {
  const folder = path.includes("/") ? path.slice(0, path.indexOf("/")) : "";
  return OTHER_FOLDERS[folder];
}

export const hugoImporter: Importer = {
  name: "hugo",
  description: "a Hugo site",
  import(source) {
    const fallback: ImportedConfig = { contents: `title: ${JSON.stringify(basename(source.root))}\n` };
    const configFile = HUGO_CONFIG_FILES.find((name) => source.files.includes(name));
    if (configFile === undefined) {
      return {
        files: [],
        pages: [],
        assets: [],
        config: fallback,
        diagnostics: [
          {
            id: "hugo.config-missing",
            severity: "error",
            message: `the source holds no ${HUGO_CONFIG_FILES.join(", ")}.`,
            pos: at(HUGO_CONFIG_FILES[0], 1),
          },
        ],
      };
    }

    const parsed = readHugoConfigurationOf(configFile, source.read(configFile));
    const config = parsed.config;
    const files: ImportFile[] = [{ path: configFile, kind: "config" }];
    if (config === undefined) return { files, pages: [], assets: [], config: fallback, diagnostics: parsed.diagnostics };

    const diagnostics: Diagnostic[] = [...parsed.diagnostics];
    if (!source.files.some((path) => under(path, config.contentDir))) {
      const line = config.settings.find((setting) => setting.key === "contentDir")?.line ?? 1;
      diagnostics.push({
        id: "hugo.directory",
        severity: "error",
        message: `content folder \`${config.contentDir}\` is not a folder inside the source.`,
        pos: at(configFile, line),
      });
      return { files, pages: [], assets: [], config: fallback, diagnostics };
    }

    const pages: ImportedPage[] = [];
    const assets: ImportedAsset[] = [];
    for (const path of source.files) {
      if (path === configFile) continue;
      if (under(path, config.contentDir)) {
        const relative = path.slice(config.contentDir.length + 1);
        if (/\.md$/i.test(relative)) {
          const page = convertHugoPage(path, source.read(path), config.taxonomies, {
            files: source.files,
            contentDir: config.contentDir,
            staticDir: config.staticDir,
          });
          files.push({ path, kind: "content" });
          pages.push({ source: page.source, destination: page.destination, contents: page.contents });
          diagnostics.push(...page.diagnostics);
        } else if (ASSET_EXTENSIONS.has(extname(relative).toLowerCase())) {
          files.push({ path, kind: "asset" });
          assets.push({ source: path, destination: relative });
        } else {
          files.push({ path, kind: "unsupported", reason: "not a Markdown page or a static file inside the content folder" });
        }
        continue;
      }
      if (under(path, config.staticDir)) {
        files.push({ path, kind: "asset" });
        assets.push({ source: path, destination: path.slice(config.staticDir.length + 1) });
        continue;
      }
      if ((HUGO_CONFIG_FILES as readonly string[]).includes(path)) {
        files.push({ path, kind: "unsupported", reason: `a second Hugo configuration file; the import reads \`${configFile}\`` });
        continue;
      }
      const reason = reasonOf(path);
      files.push({ path, kind: "unsupported", reason: reason ?? "outside the content and static folders" });
    }

    const title = config.title === "" ? basename(source.root) : config.title;
    const lines = [`title: ${JSON.stringify(title)}\n`];
    if (config.base !== "") lines.push(`base: ${JSON.stringify(config.base)}\n`);
    return {
      files,
      pages,
      assets,
      config: { source: configFile, contents: lines.join("") },
      ...(config.base === "" ? {} : { base: config.base }),
      contentRoot: `${config.contentDir}/`,
      diagnostics,
    };
  },
};
