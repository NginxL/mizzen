/**
 * Parses a Hugo configuration as data: the title, base path, content and static folders the import carries, the
 * taxonomies the site declares, and every top-level setting with the line that writes it. A setting Mizzen cannot
 * carry is named with its position, so nothing is guessed or dropped. TOML and YAML (including JSON) are read locally
 * and deterministically; no value comes from the clock, the environment, or the network.
 */
import { isMap, isScalar, LineCounter, parseDocument } from "yaml";
import type { Diagnostic, HugoConfiguration, HugoConfigurationResult, HugoSetting, HugoTaxonomy, SourcePos } from "../../contracts/index.ts";
import { normalizeBase } from "../../content/permalink.ts";
import { parseToml } from "./toml.ts";

/** The file names a Hugo site reads, in the order the importer prefers them. */
export const HUGO_CONFIG_FILES = [
  "hugo.toml",
  "hugo.yaml",
  "hugo.yml",
  "hugo.json",
  "config.toml",
  "config.yaml",
  "config.yml",
  "config.json",
] as const;

/** Why a common Hugo setting has no Mizzen equivalent. A key outside this list is named with a generic reason. */
const REASONS: Readonly<Record<string, string>> = {
  languageCode: "Mizzen reads `lang` on each page and has no site-wide language code",
  defaultContentLanguage: "Mizzen reads each page's `lang` and has no site default",
  theme: "Mizzen renders with the Lateen theme",
  themesDir: "Mizzen renders with the Lateen theme",
  taxonomies: "Mizzen has no taxonomy model; the terms are listed for a person",
  params: "theme parameters are not carried",
  markup: "Mizzen owns Markdown rendering",
  menus: "Mizzen builds navigation from folders; the menus are left for a person",
  languages: "Mizzen reads each page's `lang`; the language table is left for a person",
  module: "Mizzen reads the folder it is given",
  outputs: "Mizzen writes the site the theme provides",
  pagination: "Mizzen owns list pagination",
  sitemap: "Mizzen writes its own sitemap",
  minify: "Mizzen owns output minification",
  copyright: "the theme owns the page shell",
  enableGitInfo: "Mizzen reads the folder it is given, not Git history",
  ignoreFiles: "Mizzen reads every file under the content folder",
};

/** One top-level key the configuration names, with the line and value as read. */
interface RawSetting {
  readonly key: string;
  readonly line: number;
  readonly value?: unknown;
}

/** The keys the import carries, plus the taxonomies it reads as data. */
const SUPPORTED = new Set(["baseURL", "title", "contentDir", "staticDir"]);

/** One position at a line of the config file. */
function at(file: string, line: number, column = 1): SourcePos {
  return { file, line, column, endLine: line, endColumn: column };
}

function finding(file: string, id: string, severity: "error" | "warning", message: string, line: number): Diagnostic {
  return { id, severity, message, pos: at(file, line) };
}

/** The generic reason a setting outside the named list is reported with. */
function reasonOf(key: string): string {
  return REASONS[key] ?? "no Mizzen equivalent; review it by hand";
}

/** The path part of a base URL, normalized, so `https://example.com/docs/` becomes `/docs`. */
function baseOf(value: string): string {
  const trimmed = value.trim();
  const match = /^(?:[a-z][a-z\d+.-]*:)?\/\/[^/]*(\/.*)?$/i.exec(trimmed);
  return normalizeBase(match === null ? trimmed : (match[1] ?? ""));
}

/** A relative folder inside the source, without a trailing slash, or `undefined` for anything else. */
function folderOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const folder = value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (folder === "" || folder.startsWith("/") || folder.split("/").includes("..")) return undefined;
  return folder;
}

/** The top-level keys of a YAML document, with the line of each key, and the taxonomies it declares. */
function yamlInput(
  file: string,
  text: string,
): { readonly settings: readonly RawSetting[]; readonly taxonomies: readonly HugoTaxonomy[]; readonly diagnostics: readonly Diagnostic[] } {
  const counter = new LineCounter();
  const doc = parseDocument(text, { lineCounter: counter });
  const error = doc.errors[0];
  if (error !== undefined) {
    return {
      settings: [],
      taxonomies: [],
      diagnostics: [
        finding(file, "hugo.config", "error", `${file} is not valid YAML: ${error.message}`, error.linePos?.[0]?.line ?? 1),
      ],
    };
  }

  const diagnostics: Diagnostic[] = [];
  const settings: RawSetting[] = [];
  const taxonomies: HugoTaxonomy[] = [];
  const data = doc.toJS() as Record<string, unknown> | null;
  const root = doc.contents;
  if (root === null || root === undefined) return { settings, taxonomies, diagnostics };
  if (!isMap(root)) {
    diagnostics.push(finding(file, "hugo.config", "error", `${file} must be a mapping of settings to values.`, 1));
    return { settings, taxonomies, diagnostics };
  }

  const lineOf = (node: unknown): number => {
    const range = (node as { range?: readonly number[] } | null | undefined)?.range;
    return range === undefined ? 1 : counter.linePos(range[0]!).line;
  };

  for (const pair of root.items) {
    const keyNode = pair.key;
    if (!isScalar(keyNode) || typeof keyNode.value !== "string") continue;
    const key = keyNode.value;
    const line = lineOf(keyNode);
    settings.push({ key, line, value: data?.[key] });

    if (key !== "taxonomies") continue;
    if (!isMap(pair.value)) {
      diagnostics.push(finding(file, "hugo.config", "warning", "`taxonomies` must map a singular name to a plural one.", line));
      continue;
    }
    for (const taxonomy of pair.value.items) {
      const nameNode = taxonomy.key;
      if (!isScalar(nameNode) || typeof nameNode.value !== "string") continue;
      const plural = isScalar(taxonomy.value) && typeof taxonomy.value.value === "string" ? taxonomy.value.value : undefined;
      if (plural === undefined || plural === "") {
        diagnostics.push(
          finding(file, "hugo.config", "warning", `taxonomy \`${nameNode.value}\` must name its plural key.`, lineOf(nameNode)),
        );
        continue;
      }
      taxonomies.push({ name: plural, line: lineOf(nameNode) });
    }
  }
  return { settings, taxonomies, diagnostics };
}

/** The top-level keys of a TOML document, with the line of each key, and the taxonomies it declares. */
function tomlInput(
  file: string,
  text: string,
): { readonly settings: readonly RawSetting[]; readonly taxonomies: readonly HugoTaxonomy[]; readonly diagnostics: readonly Diagnostic[] } {
  const parsed = parseToml(text);
  if (parsed.error !== undefined) {
    return {
      settings: [],
      taxonomies: [],
      diagnostics: [finding(file, "hugo.config", "error", `${file} is not TOML the import reads: ${parsed.error.message}`, parsed.error.line)],
    };
  }

  const diagnostics: Diagnostic[] = [];
  const settings: RawSetting[] = [];
  const taxonomies: HugoTaxonomy[] = [];
  for (const table of parsed.document!.tables) {
    if (!settings.some((setting) => setting.key === table.key[0])) {
      settings.push({ key: table.key[0]!, line: table.line });
    }
  }
  for (const entry of parsed.document!.entries) {
    if (entry.key.length === 1) {
      settings.push({ key: entry.key[0]!, line: entry.line, value: entry.value });
      continue;
    }
    if (entry.key[0] !== "taxonomies" || entry.key.length !== 2) continue;
    if (typeof entry.value !== "string" || entry.value === "") {
      diagnostics.push(finding(file, "hugo.config", "warning", `taxonomy \`${entry.key[1]}\` must name its plural key.`, entry.line));
      continue;
    }
    taxonomies.push({ name: entry.value, line: entry.line });
  }
  return { settings, taxonomies, diagnostics };
}

/** Parses one Hugo configuration file. A setting the import cannot carry is reported and never silently mapped. */
export function readHugoConfigurationOf(file: string, text: string): HugoConfigurationResult {
  const input = /\.toml$/i.test(file) ? tomlInput(file, text) : yamlInput(file, text);
  const diagnostics: Diagnostic[] = [...input.diagnostics];
  if (diagnostics.some((finding) => finding.severity === "error")) return { diagnostics };

  const byKey = new Map<string, RawSetting>();
  for (const setting of input.settings) {
    if (!byKey.has(setting.key)) byKey.set(setting.key, setting);
  }
  const ordered = [...byKey.values()].sort((a, b) => a.line - b.line);

  const settings: HugoSetting[] = [];
  let title = "";
  let base = "";
  let contentDir = "content";
  let staticDir = "static";
  let refused = false;

  for (const setting of ordered) {
    if (setting.key === "contentDir" || setting.key === "staticDir") {
      const folder = folderOf(setting.value);
      if (folder === undefined) {
        diagnostics.push(
          finding(file, "hugo.directory", "error", `\`${setting.key}\` must be a relative folder inside the source.`, setting.line),
        );
        settings.push({ key: setting.key, line: setting.line, state: "unsupported", reason: "the path is not inside the source" });
        refused = true;
        continue;
      }
      if (setting.key === "contentDir") contentDir = folder;
      else staticDir = folder;
      settings.push({ key: setting.key, line: setting.line, state: "supported" });
      continue;
    }

    if (setting.key === "baseURL") {
      if (typeof setting.value === "string") {
        base = baseOf(setting.value);
        settings.push({ key: setting.key, line: setting.line, state: "supported" });
      } else {
        diagnostics.push(finding(file, "hugo.config", "warning", "`baseURL` must be a string.", setting.line));
        settings.push({ key: setting.key, line: setting.line, state: "unsupported", reason: "the value is not a string" });
      }
      continue;
    }

    if (setting.key === "title") {
      if (typeof setting.value === "string") {
        title = setting.value;
        settings.push({ key: setting.key, line: setting.line, state: "supported" });
      } else {
        diagnostics.push(finding(file, "hugo.config", "warning", "`title` must be a string.", setting.line));
        settings.push({ key: setting.key, line: setting.line, state: "unsupported", reason: "the value is not a string" });
      }
      continue;
    }

    if (SUPPORTED.has(setting.key)) continue;
    const reason = reasonOf(setting.key);
    diagnostics.push(
      finding(file, "hugo.unsupported", "warning", `Hugo setting \`${setting.key}\` has no Mizzen equivalent: ${reason}.`, setting.line),
    );
    settings.push({ key: setting.key, line: setting.line, state: "unsupported", reason });
  }

  if (refused) return { diagnostics };

  const taxonomies = [...input.taxonomies]
    .sort((a, b) => a.line - b.line || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .filter((taxonomy, index, all) => all.findIndex((other) => other.name === taxonomy.name) === index);
  return {
    config: {
      version: 1,
      format: "mizzen-hugo-config",
      file,
      title,
      base,
      contentDir,
      staticDir,
      taxonomies,
      settings,
    },
    diagnostics,
  };
}
