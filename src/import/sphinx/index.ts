/**
 * The importer `mizzen import sphinx` selects: a Sphinx project. `conf.py` names the project and root document, every
 * `.rst` page is converted, every other file is copied or reported, and the root document's toctrees become the
 * generated navigation. `conf.py` is read as text, never executed, and only this folder is read.
 */
import { stringify } from "yaml";
import type { Diagnostic } from "../../contracts/index.ts";
import type { ImportedAsset, ImportedConfig, ImportedPage, ImportFile, Importer } from "../contract.ts";
import { pageUrl } from "../mapping.ts";
import {
  convertSphinxPage,
  sphinxDestination,
  sphinxDocname,
  sphinxTitle,
  type SphinxTarget,
  type SphinxToctree,
} from "./content.ts";

/** The project configuration a Sphinx source must hold. */
const CONFIG = "conf.py";

/** The folder the Sphinx build writes; the import never reads it. */
const BUILD_DIR = "_build";

/** The root document when `conf.py` names none. */
const ROOT_DOC = "index";

/** Why a Markdown file has no destination: Sphinx needs MyST to read it. */
const MYST_REASON = "Sphinx reads reStructuredText; Markdown needs MyST, which this import does not read";

/** The configuration written when `conf.py` names no project. */
const FALLBACK: ImportedConfig = { contents: "title: Sphinx site\n" };

/** One navigation entry, the shape the MkDocs importer writes. */
type NavEntry = { readonly title: string; readonly url: string } | { readonly title: string; readonly children: readonly NavEntry[] };

/** A string literal assignment in `conf.py`, with the line that holds it. */
function literal(text: string, key: string): { value: string; line: number } | undefined {
  const pattern = new RegExp(`^\\s*${key}\\s*=\\s*(?:[rub]{0,2})?(["'])(.*?)\\1\\s*$`, "u");
  const lines = text.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const match = pattern.exec(lines[index] ?? "");
    if (match !== null) return { value: match[2] ?? "", line: index + 1 };
  }
  return undefined;
}

/** A diagnostic at one line of `conf.py`; the import never fails for a source it can still read. */
function configFinding(id: string, message: string, line: number): Diagnostic {
  return { id, severity: "warning", message, pos: { file: CONFIG, line, column: 1, endLine: line, endColumn: 1 } };
}

/** The generated title, quoted when YAML would read it as anything but a plain string. */
function titleLine(value: string | undefined): string {
  const title = value !== undefined && value.trim() !== "" ? value : "Sphinx site";
  return `title: ${/^[\w .-]+$/u.test(title) ? title : JSON.stringify(title)}\n`;
}

/**
 * The generated navigation: every toctree entry named by the root document and its pages, in toctree order. A page is
 * listed once, so a diamond or a cycle cannot repeat or loop; a caption becomes one group around its entries.
 */
function navigationOf(master: string, toctrees: ReadonlyMap<string, readonly SphinxToctree[]>): ImportedConfig | undefined {
  const seen = new Set<string>();
  const entriesOf = (docname: string): NavEntry[] => {
    if (seen.has(docname)) return [];
    seen.add(docname);
    const entries: NavEntry[] = [];
    for (const tree of toctrees.get(docname) ?? []) {
      const children: NavEntry[] = [];
      for (const entry of tree.entries) {
        if (seen.has(entry.docname)) continue;
        const nested = entriesOf(entry.docname);
        children.push(
          nested.length === 0
            ? { title: entry.title, url: pageUrl(entry.destination) }
            : { title: entry.title, children: nested },
        );
      }
      if (children.length === 0) continue;
      if (tree.caption !== undefined && tree.caption !== "") entries.push({ title: tree.caption, children });
      else entries.push(...children);
    }
    return entries;
  };
  const main = entriesOf(master);
  return main.length === 0 ? undefined : { source: CONFIG, contents: stringify({ main }) };
}

export const sphinxImporter: Importer = {
  name: "sphinx",
  description: "a Sphinx project",
  import(source) {
    if (!source.files.includes(CONFIG)) {
      return {
        files: [],
        pages: [],
        assets: [],
        config: FALLBACK,
        diagnostics: [{ id: "import.config-invalid", severity: "error", message: "conf.py is missing, so the import has no project title.", pos: { file: CONFIG, line: 1, column: 1, endLine: 1, endColumn: 1 } }],
      };
    }

    const config = source.read(CONFIG);
    const title = literal(config, "project");
    const root = literal(config, "root_doc") ?? literal(config, "master_doc") ?? { value: ROOT_DOC, line: 1 };
    const rootDocname = root.value.replace(/\.rst$/iu, "").replace(/^\/+/u, "");

    const files: ImportFile[] = [];
    for (const path of source.files) {
      if (path === CONFIG) files.push({ path, kind: "config" });
      else if (path === BUILD_DIR || path.startsWith(`${BUILD_DIR}/`)) {
        files.push({ path, kind: "unsupported", reason: "inside _build, which the Sphinx build writes" });
      } else if (/\.rst$/iu.test(path)) files.push({ path, kind: "content" });
      else if (/\.md$/iu.test(path)) files.push({ path, kind: "unsupported", reason: MYST_REASON });
      else files.push({ path, kind: "asset" });
    }

    const targets = new Map<string, SphinxTarget>();
    for (const file of files) {
      if (file.kind !== "content") continue;
      targets.set(sphinxDocname(file.path), {
        docname: sphinxDocname(file.path),
        destination: sphinxDestination(file.path),
        title: sphinxTitle(source.read(file.path), file.path),
      });
    }

    const diagnostics: Diagnostic[] = [];
    if (!targets.has(rootDocname)) {
      diagnostics.push(
        configFinding(
          "import.master-doc",
          `root document \`${rootDocname}.rst\` is missing, so the import writes no navigation.`,
          root.line,
        ),
      );
    }

    const known = new Set(source.files);
    const pages: ImportedPage[] = [];
    const assets: ImportedAsset[] = [];
    const toctrees = new Map<string, readonly SphinxToctree[]>();
    for (const file of files) {
      if (file.kind === "content") {
        const page = convertSphinxPage(source.read(file.path), {
          source: file.path,
          destination: sphinxDestination(file.path),
          files: known,
          targets,
        });
        pages.push({ source: page.source, destination: page.destination, contents: page.contents, blocks: page.blocks });
        diagnostics.push(...page.diagnostics);
        toctrees.set(sphinxDocname(file.path), page.toctrees);
      } else if (file.kind === "asset") {
        assets.push({ source: file.path, destination: file.path });
      }
    }

    const navigation = navigationOf(rootDocname, toctrees);
    return {
      files,
      pages,
      assets,
      config: { source: CONFIG, contents: titleLine(title?.value) },
      ...(navigation === undefined ? {} : { navigation }),
      diagnostics,
    };
  },
};
