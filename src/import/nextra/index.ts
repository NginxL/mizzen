/**
 * The importer `mizzen import nextra` selects: a Nextra Pages Router project. Every Markdown and MDX page under
 * `pages/` keeps its path with a `.md` extension; `_meta.json` files become the generated navigation in the order they
 * declare; `public/` and page-adjacent static files are copied. A standalone `Callout` becomes a directive, theme
 * imports are removed, and every other component, expression, and `_meta` key is reported at its line.
 */
import { basename, extname } from "node:path";
import { stringify } from "yaml";
import type { Diagnostic, NextraFolder, NextraUrl } from "../../contracts/index.ts";
import type { ImportedAsset, ImportedConfig, ImportedPage, ImportFile, Importer } from "../contract.ts";
import { NAVIGATION_DESTINATION } from "../mapping.ts";
import { ASSET_EXTENSIONS } from "../plain.ts";
import { NEXTRA_PAGES_ROOT, convertNextraPage, readNextraSiteOf } from "./site.ts";

/** A navigation entry Mizzen's navigation file reads: a link or one level of children. */
type NavOut = { readonly title: string; readonly children: readonly NavOut[] } | { readonly title: string; readonly url: string };

/** The navigation tree of the parsed page order: a folder's index page becomes the folder's link. */
function navigationOf(urls: readonly NextraUrl[], folders: readonly NextraFolder[]): ImportedConfig | undefined {
  const titles = new Map(folders.map((folder) => [folder.path, folder.title]));
  const entriesUnder = (prefix: string): NavOut[] => {
    const seen = new Set<string>();
    const out: NavOut[] = [];
    for (const entry of urls) {
      if (!entry.destination.startsWith(prefix)) continue;
      const rest = entry.destination.slice(prefix.length);
      const slash = rest.indexOf("/");
      const name = slash === -1 ? rest : rest.slice(0, slash);
      if (name === "" || seen.has(name)) continue;
      seen.add(name);
      if (slash === -1) {
        out.push({ title: entry.title, url: entry.url });
        continue;
      }
      const index = urls.find((page) => page.destination === `${prefix}${name}/index.md`);
      const children = entriesUnder(`${prefix}${name}/`).filter(
        (child) => index === undefined || !("url" in child && child.url === index.url),
      );
      if (index === undefined) out.push({ title: titles.get(`${prefix}${name}`) ?? name, children });
      else if (children.length === 0) out.push({ title: index.title, url: index.url });
      else out.push({ title: index.title, children });
    }
    return out;
  };
  const main = entriesUnder("");
  return main.length === 0 ? undefined : { contents: stringify({ main }) };
}

export const nextraImporter: Importer = {
  name: "nextra",
  description: "a Nextra site",
  import(source) {
    const prefix = `${NEXTRA_PAGES_ROOT}/`;
    const read = new Set(
      source.files.filter(
        (path) => path.startsWith(prefix) && (/\.mdx?$/i.test(path) || basename(path) === "_meta.json"),
      ),
    );
    const parsed = readNextraSiteOf([...read].map((path) => ({ path, text: source.read(path) })));
    const config: ImportedConfig = { contents: `title: ${JSON.stringify(basename(source.root))}\n` };
    const diagnostics: Diagnostic[] = [...parsed.diagnostics];
    if (parsed.site === undefined) return { files: [], pages: [], assets: [], config, diagnostics };

    const files: ImportFile[] = [];
    const pages: ImportedPage[] = [];
    const assets: ImportedAsset[] = [];
    for (const path of source.files) {
      if (path.startsWith(prefix)) {
        const relative = path.slice(prefix.length);
        const name = basename(path);
        if (name === "_meta.json") {
          files.push({ path, kind: "unsupported", reason: `merged into ${NAVIGATION_DESTINATION}` });
          continue;
        }
        if (/^_meta\.(?:js|ts|mjs|cjs)$/.test(name)) {
          files.push({ path, kind: "unsupported", reason: "only `_meta.json` is read; convert it or add the order by hand" });
          continue;
        }
        if (/\.mdx?$/i.test(path) && !name.startsWith("_")) {
          files.push({ path, kind: "content" });
          pages.push({
            source: path,
            destination: relative.replace(/\.mdx$/i, ".md"),
            contents: convertNextraPage(source.read(path)),
          });
          continue;
        }
        if (!name.startsWith("_") && ASSET_EXTENSIONS.has(extname(path).toLowerCase())) {
          files.push({ path, kind: "asset" });
          assets.push({ source: path, destination: relative });
          continue;
        }
        files.push({
          path,
          kind: "unsupported",
          reason: name.startsWith("_") ? "a Nextra special file, not a page" : "not a Markdown page or static file",
        });
        continue;
      }
      if (path.startsWith("public/") && path !== "public/") {
        files.push({ path, kind: "asset" });
        assets.push({ source: path, destination: path.slice("public/".length) });
        continue;
      }
      files.push({ path, kind: "unsupported", reason: "outside the pages folder and the public assets" });
    }

    const navigation = navigationOf(parsed.site.navigation, parsed.site.folders);
    return {
      files,
      pages,
      assets,
      config,
      ...(navigation === undefined ? {} : { navigation }),
      diagnostics,
    };
  },
};
