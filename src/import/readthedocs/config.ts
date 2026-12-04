/**
 * Parses a Read the Docs v2 configuration file as data: the docs folder and Sphinx builder the import carries, the
 * tool versions the host pins, and every setting with the line that writes it. A setting Mizzen cannot carry is named
 * with its position, and a key the v2 reference does not define is an error, so nothing is guessed or dropped.
 */
import { isMap, isScalar, LineCounter, parseDocument } from "yaml";
import type {
  Diagnostic,
  ReadTheDocsBuilder,
  ReadTheDocsConfiguration,
  ReadTheDocsConfigurationResult,
  ReadTheDocsSetting,
  ReadTheDocsTool,
  SourcePos,
} from "../../contracts/index.ts";

/** The file names Read the Docs reads, in the order the importer prefers them. */
export const READTHEDOCS_CONFIG_FILES = [".readthedocs.yaml", ".readthedocs.yml", "readthedocs.yaml"] as const;

/** The keys the Read the Docs v2 reference defines. */
const TOP_LEVEL = new Set([
  "version",
  "formats",
  "python",
  "conda",
  "build",
  "sphinx",
  "mkdocs",
  "submodules",
  "search",
  "doctype",
]);

/** The `sphinx` keys the parse reads. */
const SPHINX = new Set(["configuration", "fail_on_warning", "builder"]);

/** The `build.tools` names the host accepts. */
const TOOLS = new Set(["python", "nodejs", "ruby", "rust", "golang"]);

/** Why a known setting has no Mizzen equivalent. */
const REASONS: Readonly<Record<string, string>> = {
  formats: "the host builds PDF, ePub, and htmlzip; Mizzen writes HTML",
  python: "the host installs Python packages; Mizzen builds with Node",
  conda: "the host creates a Conda environment; Mizzen builds with Node",
  build: "the host picks its image and tool versions; Mizzen runs the build",
  mkdocs: "use `mizzen import mkdocs` for the MkDocs project",
  submodules: "the host checks out submodules; Mizzen reads the folder it is given",
  search: "the host ranks its search; Mizzen builds its own index",
  doctype: "the host writes its page shell; the theme owns it",
};

/** One position at a line of the config file. */
function at(file: string, line: number, column = 1): SourcePos {
  return { file, line, column, endLine: line, endColumn: column };
}

function diagnostic(file: string, id: string, severity: "error" | "warning", message: string, line: number, column = 1): Diagnostic {
  return { id, severity, message, pos: at(file, line, column) };
}

/** The line of a YAML node, or 1 when the node carries no range. */
function lineOf(node: unknown, counter: LineCounter): number {
  const range = (node as { range?: readonly number[] } | null | undefined)?.range;
  return range === undefined ? 1 : counter.linePos(range[0]!).line;
}

/** The column of a YAML node. */
function columnOf(node: unknown, counter: LineCounter): number {
  const range = (node as { range?: readonly number[] } | null | undefined)?.range;
  return range === undefined ? 1 : counter.linePos(range[0]!).col;
}

/** The scalar text of a node, or `undefined` for a map, a list, or nothing. */
function scalarOf(node: unknown): string | undefined {
  return isScalar(node) && typeof node.value === "string" ? node.value : undefined;
}

/** The folder of `sphinx.configuration`, or `undefined` when it is not a relative path inside the source. */
function docsRootOf(configuration: string): string | undefined {
  const path = configuration.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const segments = path === "" ? [] : path.split("/");
  if (path.startsWith("/") || segments.includes("..")) return undefined;
  return segments.slice(0, -1).join("/");
}

/** Compares by code point, never by locale, so two runs order the same. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Parses one config file. A missing or non-v2 `version` refuses the document, so the caller cannot guess keys. */
export function readTheDocsConfigurationOf(file: string, text: string): ReadTheDocsConfigurationResult {
  const counter = new LineCounter();
  const doc = parseDocument(text, { lineCounter: counter });
  const yamlError = doc.errors[0];
  if (yamlError !== undefined) {
    const start = yamlError.linePos?.[0];
    return {
      diagnostics: [
        diagnostic(file, "readthedocs.yaml", "error", `${file} is not valid YAML: ${yamlError.message}`, start?.line ?? 1, start?.col ?? 1),
      ],
    };
  }

  const versionNode = doc.get("version", true);
  const versionLine = lineOf(versionNode, counter);
  const version = isScalar(versionNode) ? versionNode.value : undefined;
  if (version !== 2 && version !== "2") {
    return {
      diagnostics: [
        diagnostic(file, "readthedocs.version", "error", "`version` must be 2; a v1 file means different keys.", versionLine),
      ],
    };
  }

  const diagnostics: Diagnostic[] = [];
  const settings: ReadTheDocsSetting[] = [{ key: "version", line: versionLine, state: "supported" }];
  const tools: ReadTheDocsTool[] = [];
  let docsRoot = "";
  let builder: ReadTheDocsBuilder = "html";

  const root = doc.contents;
  if (isMap(root)) {
    for (const pair of root.items) {
      const keyNode = pair.key;
      if (!isScalar(keyNode) || typeof keyNode.value !== "string") continue;
      const key = keyNode.value;
      const line = lineOf(keyNode, counter);
      if (key === "version") continue;

      if (!TOP_LEVEL.has(key)) {
        diagnostics.push(diagnostic(file, "readthedocs.unknown", "error", `\`${key}\` is not a Read the Docs v2 setting; review it by hand.`, line));
        settings.push({ key, line, state: "unsupported", reason: "not part of the Read the Docs v2 configuration" });
        continue;
      }

      if (key === "sphinx") {
        if (!isMap(pair.value)) {
          diagnostics.push(diagnostic(file, "readthedocs.unknown", "error", "`sphinx` must be a mapping.", line));
          continue;
        }
        for (const sphinxPair of pair.value.items) {
          const sphinxKeyNode = sphinxPair.key;
          if (!isScalar(sphinxKeyNode) || typeof sphinxKeyNode.value !== "string") continue;
          const sphinxKey = sphinxKeyNode.value;
          const sphinxLine = lineOf(sphinxKeyNode, counter);
          const full = `sphinx.${sphinxKey}`;
          if (!SPHINX.has(sphinxKey)) {
            diagnostics.push(diagnostic(file, "readthedocs.unknown", "error", `\`${full}\` is not a Read the Docs v2 setting; review it by hand.`, sphinxLine));
            settings.push({ key: full, line: sphinxLine, state: "unsupported", reason: "not part of the Read the Docs v2 configuration" });
            continue;
          }
          if (sphinxKey === "configuration") {
            const configuration = scalarOf(sphinxPair.value);
            const folder = configuration === undefined ? undefined : docsRootOf(configuration);
            if (folder === undefined) {
              diagnostics.push(
                diagnostic(file, "readthedocs.docs-root", "error", "`sphinx.configuration` must be a relative path inside the source.", sphinxLine),
              );
              settings.push({ key: full, line: sphinxLine, state: "unsupported", reason: "the path is not inside the source" });
              continue;
            }
            docsRoot = folder;
            settings.push({ key: full, line: sphinxLine, state: "supported" });
            continue;
          }
          if (sphinxKey === "builder") {
            const value = scalarOf(sphinxPair.value);
            if (value === "html" || value === "dirhtml") {
              builder = value;
              settings.push({ key: full, line: sphinxLine, state: "supported" });
            } else {
              diagnostics.push(
                diagnostic(file, "readthedocs.unsupported", "warning", `builder \`${value ?? ""}\` writes URLs the import does not map; folder URLs are used.`, sphinxLine),
              );
              settings.push({ key: full, line: sphinxLine, state: "unsupported", reason: "the import maps the html and dirhtml builders only" });
            }
            continue;
          }
          diagnostics.push(
            diagnostic(file, "readthedocs.unsupported", "warning", "`sphinx.fail_on_warning` has no Mizzen equivalent: Mizzen reports warnings as items.", sphinxLine),
          );
          settings.push({ key: full, line: sphinxLine, state: "unsupported", reason: "Mizzen reports warnings instead of failing the build" });
        }
        continue;
      }

      if (key === "build") {
        diagnostics.push(diagnostic(file, "readthedocs.unsupported", "warning", `\`build\` has no Mizzen equivalent: ${REASONS["build"]}.`, line));
        settings.push({ key, line, state: "unsupported", reason: REASONS["build"]! });
        const toolsNode = isMap(pair.value) ? pair.value.get("tools", true) : undefined;
        if (isMap(toolsNode)) {
          for (const toolPair of toolsNode.items) {
            const toolNode = toolPair.key;
            if (!isScalar(toolNode) || typeof toolNode.value !== "string") continue;
            const tool = toolNode.value;
            const toolLine = lineOf(toolNode, counter);
            const versionText = isScalar(toolPair.value) ? String(toolPair.value.value ?? "") : "";
            if (!TOOLS.has(tool)) {
              diagnostics.push(diagnostic(file, "readthedocs.unknown", "error", `\`build.tools.${tool}\` is not a Read the Docs tool; review it by hand.`, toolLine));
              continue;
            }
            tools.push({ tool, version: versionText, line: toolLine });
          }
        }
        continue;
      }

      diagnostics.push(diagnostic(file, "readthedocs.unsupported", "warning", `\`${key}\` has no Mizzen equivalent: ${REASONS[key] ?? "the import does not carry it"}.`, line));
      settings.push({ key, line, state: "unsupported", reason: REASONS[key] ?? "no Mizzen equivalent" });
    }
  }

  const config: ReadTheDocsConfiguration = {
    version: 1,
    format: "mizzen-readthedocs-config",
    file,
    docsRoot,
    builder,
    tools: [...tools].sort((a, b) => byCodePoint(a.tool, b.tool)),
    settings: [...settings].sort((a, b) => a.line - b.line),
  };
  return { config, diagnostics };
}
