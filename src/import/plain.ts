/**
 * The small importer `mizzen import plain` selects: a folder of plain Markdown and static files. Every `.md` keeps its
 * path, an `.mdx` page becomes `.md` and carries a warning that its components need a person, a static file is copied,
 * and `mizzen.yml` becomes the generated config. The command tests its wiring against this importer.
 */
import { basename, extname } from "node:path";
import type { Diagnostic } from "../contracts/index.ts";
import { MDX } from "../content/discover.ts";
import { parseFrontMatter } from "../content/frontmatter.ts";
import { frontMatterKeySpan } from "../knowledge/span.ts";
import { lowerMdx } from "../markdown/mdx.ts";
import type { ImportedAsset, ImportedConfig, ImportedPage, ImportFile, Importer, ImportOutcome, ImportSource } from "./contract.ts";

/** Files copied without changing a byte. */
export const ASSET_EXTENSIONS = new Set([
  ".css",
  ".gif",
  ".ico",
  ".jpeg",
  ".jpg",
  ".js",
  ".mjs",
  ".mp4",
  ".otf",
  ".pdf",
  ".png",
  ".svg",
  ".ttf",
  ".webm",
  ".webp",
  ".woff",
  ".woff2",
  ".zip",
]);

/** One warning per MDX page: its text migrates, its components do not. */
function mdxWarning(path: string): Diagnostic {
  return {
    id: "import.mdx",
    severity: "warning",
    message: "copied as Markdown; its JSX components need a person to convert them",
    pos: { file: path, line: 1, column: 1, endLine: 1, endColumn: 1 },
  };
}

function importPlain(source: ImportSource, safeMdx: boolean): ImportOutcome {
  const files: ImportFile[] = [];
  const pages: ImportedPage[] = [];
  const assets: ImportedAsset[] = [];
  const diagnostics: Diagnostic[] = [];
  let config: ImportedConfig | undefined;

  for (const path of source.files) {
    if (path === "mizzen.yml") {
      files.push({ path, kind: "config" });
      config = { source: path, contents: source.read(path) };
    } else if (/\.md$/i.test(path) || MDX.test(path)) {
      files.push({ path, kind: "content" });
      const contents = source.read(path);
      if (safeMdx && MDX.test(path)) {
        const front = parseFrontMatter(contents, path);
        const mdx = lowerMdx(front.body, path, front.bodyLine);
        diagnostics.push(...front.diagnostics, ...mdx.diagnostics);
        if (front.data.example !== undefined) {
          diagnostics.push({
            id: "mdx.example",
            severity: "error",
            message: "Interactive examples are outside the MDX subset.",
            pos: frontMatterKeySpan(contents, path, "example") ?? { file: path, line: 1, column: 1, endLine: 1, endColumn: 1 },
          });
        }
        if (mdx.tree === undefined || front.data.example !== undefined || front.diagnostics.some((d) => d.severity === "error")) continue;
      } else if (MDX.test(path)) {
        diagnostics.push(mdxWarning(path));
      }
      pages.push({ source: path, destination: safeMdx ? path : path.replace(MDX, ".md"), contents });
    } else if (ASSET_EXTENSIONS.has(extname(path).toLowerCase())) {
      files.push({ path, kind: "asset" });
      assets.push({ source: path, destination: path });
    } else {
      files.push({ path, kind: "unsupported", reason: "not a Markdown page, a static file, or mizzen.yml" });
    }
  }

  return {
    files,
    pages,
    assets,
    config: config ?? { contents: `title: ${JSON.stringify(basename(source.root))}\n` },
    diagnostics,
  };
}

export const plainImporter: Importer = {
  name: "plain",
  description: "a folder of plain Markdown and static files",
  import: (source) => importPlain(source, false),
};

export const mdxImporter: Importer = {
  name: "mdx",
  description: "a folder of Markdown, safe MDX, and static files",
  import: (source) => importPlain(source, true),
};
