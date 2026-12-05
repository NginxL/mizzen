import { stringify as stringifyYaml } from "yaml";
import type { Diagnostic } from "../contracts/diagnostic.ts";
import type {
  HostingBuildSettings,
  HostingConfigImportInput,
  HostingConfigImportResult,
  HostingHeaderRule,
  HostingRedirectRule,
  HostingSemanticDifference,
} from "../contracts/hosting-config.ts";
import type { SourcePos } from "../contracts/source.ts";
import { sitePath, splitRedirectTarget } from "../outputs/redirects.ts";
import { JsonPositionError, member, parseJsonWithPositions, type JsonNode } from "../surface/json-pos.ts";
import { accuracyReport } from "./accuracy.ts";

type TomlScalar = string | number | boolean;
type TomlValue = TomlScalar | readonly TomlScalar[] | Readonly<Record<string, TomlScalar>>;

interface TomlEntry {
  readonly key: string;
  readonly value: TomlValue;
  readonly pos: SourcePos;
}

interface TomlSection {
  readonly path: readonly string[];
  readonly isArray: boolean;
  readonly pos: SourcePos;
  readonly entries: TomlEntry[];
}

interface TomlParseResult {
  readonly rootEntries: readonly TomlEntry[];
  readonly sections: readonly TomlSection[];
  readonly errors: readonly { readonly message: string; readonly pos: SourcePos }[];
}

function posAt(file: string, line: number, column = 1, endColumn = column): SourcePos {
  return { file, line, column, endLine: line, endColumn: Math.max(column, endColumn) };
}

function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function stripTomlComment(line: string): string {
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote !== undefined) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "#") return line.slice(0, i);
  }
  return line;
}

function splitTopLevel(text: string, sep: string): string[] | undefined {
  const parts: string[] = [];
  let quote: string | undefined;
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote !== undefined) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") {
      depth--;
      if (depth < 0) return undefined;
    } else if (depth === 0 && ch === sep) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (quote !== undefined || depth !== 0) return undefined;
  parts.push(text.slice(start));
  return parts;
}

function parseTomlKey(raw: string): string | undefined {
  const part = raw.trim();
  if (part.startsWith('"') && part.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(part);
      return typeof parsed === "string" ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  if (part.startsWith("'") && part.endsWith("'")) return part.slice(1, -1);
  return /^[A-Za-z0-9_-]+$/.test(part) ? part : undefined;
}

function parseTomlScalar(raw: string): TomlScalar | undefined {
  const text = raw.trim();
  if (text === "true") return true;
  if (text === "false") return false;
  if (text.startsWith('"') && text.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(text);
      return typeof parsed === "string" ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1);
  if (/^[+-]?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  return undefined;
}

function parseTomlValue(raw: string): TomlValue | undefined {
  const text = raw.trim();
  if (text.startsWith("[") && text.endsWith("]")) {
    const inner = text.slice(1, -1).trim();
    if (inner === "") return [];
    const parts = splitTopLevel(inner, ",");
    if (parts === undefined) return undefined;
    const out: TomlScalar[] = [];
    for (const part of parts) {
      if (part.trim() === "" && part === parts.at(-1)) continue;
      const scalar = parseTomlScalar(part);
      if (scalar === undefined) return undefined;
      out.push(scalar);
    }
    return out;
  }
  if (text.startsWith("{") && text.endsWith("}")) {
    const inner = text.slice(1, -1).trim();
    if (inner === "") return {};
    const parts = splitTopLevel(inner, ",");
    if (parts === undefined) return undefined;
    const out: Record<string, TomlScalar> = {};
    for (const part of parts) {
      const eq = splitTopLevel(part, "=");
      if (eq === undefined || eq.length !== 2) return undefined;
      const key = parseTomlKey(eq[0]!);
      const val = parseTomlScalar(eq[1]!);
      if (key === undefined || val === undefined) return undefined;
      out[key] = val;
    }
    return out;
  }
  return parseTomlScalar(text);
}

function parseHostingToml(text: string, file: string): TomlParseResult {
  const rootEntries: TomlEntry[] = [];
  const sections: TomlSection[] = [];
  const errors: { message: string; pos: SourcePos }[] = [];
  let current: TomlSection | undefined;

  for (const [index, rawLine] of text.split(/\r\n?|\n/).entries()) {
    const lineNum = index + 1;
    const clean = stripTomlComment(rawLine);
    const trimmed = clean.trim();
    if (trimmed === "") continue;
    const col = clean.length - clean.trimStart().length + 1;
    const pos = posAt(file, lineNum, col, col + trimmed.length - 1);

    if (trimmed.startsWith("[[") && trimmed.endsWith("]]")) {
      const parts = splitTopLevel(trimmed.slice(2, -2), ".");
      const path = parts?.map(parseTomlKey);
      if (path === undefined || path.length === 0 || path.some((p) => p === undefined)) {
        errors.push({ message: "Invalid TOML array-of-tables header.", pos });
        continue;
      }
      current = { path: path as string[], isArray: true, pos, entries: [] };
      sections.push(current);
      continue;
    }

    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const parts = splitTopLevel(trimmed.slice(1, -1), ".");
      const path = parts?.map(parseTomlKey);
      if (path === undefined || path.length === 0 || path.some((p) => p === undefined)) {
        errors.push({ message: "Invalid TOML table header.", pos });
        continue;
      }
      current = { path: path as string[], isArray: false, pos, entries: [] };
      sections.push(current);
      continue;
    }

    const eq = splitTopLevel(trimmed, "=");
    if (eq === undefined || eq.length < 2) {
      errors.push({ message: "Expected a TOML `key = value` assignment or table header.", pos });
      continue;
    }
    const rawKey = eq[0]!;
    const key = parseTomlKey(rawKey);
    const rawVal = eq.slice(1).join("=");
    const value = parseTomlValue(rawVal);
    if (key === undefined || value === undefined) {
      errors.push({ message: "Unsupported or invalid TOML key or value.", pos });
      continue;
    }
    const keyPos = posAt(file, lineNum, col, col + rawKey.trimEnd().length - 1);
    const entry: TomlEntry = { key, value, pos: keyPos };
    if (current === undefined) rootEntries.push(entry);
    else current.entries.push(entry);
  }

  return { rootEntries, sections, errors };
}

function literalPath(path: string): boolean {
  return /^\/(?:[a-z\d._~-]+\/)*[a-z\d._~-]*$/i.test(path) && !path.split("/").some((segment) => segment === "." || segment === "..");
}

function normalizeDestination(value: string, base: string): string | undefined {
  if (/[\s\p{Cc}\\*<>"`]|:[a-z_]/iu.test(value.replace(/^https:/i, ""))) return undefined;
  const [path, suffix] = splitRedirectTarget(value);
  if (literalPath(path)) return sitePath(path, base) + suffix;
  if (!/^https:\/\/[^/]+(?:\/.*)?$/i.test(path)) return undefined;
  const url = URL.parse(value);
  if (url === null || url.username !== "" || url.password !== "") return undefined;
  const slash = path.indexOf("/", "https://".length);
  return slash === -1 || literalPath(path.slice(slash)) ? value : undefined;
}

function normalizeSourceDir(value: string): string | undefined {
  const cleaned = value.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  if (cleaned === "" || cleaned === ".") return ".";
  if (cleaned.startsWith("/") || cleaned.includes("\\") || /[\u0000-\u001f\u007f]/.test(cleaned)) return undefined;
  if (cleaned.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return undefined;
  return cleaned;
}

function isSupportedRedirectStatus(status: unknown): status is 301 | 302 | 303 | 307 | 308 {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

interface Collector {
  readonly diagnostics: Diagnostic[];
  readonly semanticDifferences: HostingSemanticDifference[];
  readonly headers: HostingHeaderRule[];
  readonly redirects: HostingRedirectRule[];
  readonly translatedRedirects: Record<string, string>;
  readonly seenRedirectSources: Set<string>;
  build: HostingBuildSettings;
  sourceDir?: string;
}

function createCollector(): Collector {
  return {
    diagnostics: [],
    semanticDifferences: [],
    headers: [],
    redirects: [],
    translatedRedirects: {},
    seenRedirectSources: new Set(),
    build: {},
  };
}

function reportError(collector: Collector, id: string, message: string, pos: SourcePos): void {
  collector.diagnostics.push({ id: `hosting-config.${id}`, message, pos, severity: "error" });
}

function reportSemantic(
  collector: Collector,
  field: string,
  hostValue: unknown,
  reason: string,
  pos: SourcePos,
  mizzenField?: string,
  mizzenValue?: unknown,
): void {
  collector.semanticDifferences.push({
    field,
    hostValue,
    ...(mizzenField === undefined ? {} : { mizzenField }),
    ...(mizzenValue === undefined ? {} : { mizzenValue }),
    reason,
    pos,
  });
  collector.diagnostics.push({
    id: "hosting-config.semantic-difference",
    message: `${field}: ${reason}`,
    pos,
    severity: "warning",
  });
}

function addRedirect(
  collector: Collector,
  source: string,
  destination: string,
  base: string,
  pos: SourcePos,
  status: number | undefined,
  force: boolean | undefined,
  statusNote?: string,
): void {
  const fromPath = sitePath(source, base);
  const toTarget = normalizeDestination(destination, base);
  if (toTarget === undefined) {
    reportError(collector, "unsupported-rule", "Expected a literal destination path or HTTPS URL without wildcards or placeholders.", pos);
    return;
  }
  if (collector.seenRedirectSources.has(fromPath)) {
    reportError(collector, "shadowed-rule", `A preceding redirect already claims ${JSON.stringify(fromPath)}; review first-match order.`, pos);
    return;
  }
  collector.seenRedirectSources.add(fromPath);
  collector.redirects.push({
    source: fromPath,
    destination: toTarget,
    ...(status === undefined ? {} : { status }),
    ...(force === undefined ? {} : { force }),
    pos,
  });
  collector.translatedRedirects[fromPath] = toTarget;

  if (status !== undefined) {
    reportSemantic(
      collector,
      "redirects.status",
      status,
      statusNote ?? `Mizzen emits static HTML redirect pages without HTTP ${status} status codes.`,
      pos,
      "redirects",
      toTarget,
    );
  }
  if (force === true) {
    reportSemantic(
      collector,
      "redirects.force",
      true,
      "Mizzen static redirect pages cannot shadow existing content pages or static assets.",
      pos,
      "redirects",
      toTarget,
    );
  }
  if (splitRedirectTarget(toTarget)[1].startsWith("?")) {
    reportSemantic(
      collector,
      "redirects.query",
      toTarget,
      "Mizzen writes the literal target URL; host-specific query parameter forwarding or merging does not run.",
      pos,
      "redirects",
      toTarget,
    );
  }
}

function readNetlify(text: string, file: string, base: string, collector: Collector): void {
  const parsed = parseHostingToml(text, file);
  for (const err of parsed.errors) {
    reportError(collector, "invalid-toml", err.message, err.pos);
  }
  for (const entry of parsed.rootEntries) {
    reportError(collector, "unsupported-setting", `Top-level Netlify setting ${JSON.stringify(entry.key)} is not supported.`, entry.pos);
  }

  let activeHeader: { forPath?: string; values: Record<string, string>; pos: SourcePos; invalid: boolean } | undefined;
  const flushHeader = (): void => {
    if (activeHeader === undefined) return;
    if (activeHeader.invalid || activeHeader.forPath === undefined) {
      reportError(collector, "unsupported-rule", "Expected a Netlify [[headers]] rule with `for` and string header values.", activeHeader.pos);
    } else {
      collector.headers.push({ source: activeHeader.forPath, headers: activeHeader.values, pos: activeHeader.pos });
      reportSemantic(
        collector,
        "headers",
        { for: activeHeader.forPath, values: activeHeader.values },
        "Mizzen does not configure arbitrary response headers in mizzen.yml (only `api.headers: true` emits `/api/*` `_headers`).",
        activeHeader.pos,
      );
    }
    activeHeader = undefined;
  };

  for (const section of parsed.sections) {
    const [head, sub, ...rest] = section.path;
    if (head === "headers" && !section.isArray && sub === "values" && rest.length === 0 && activeHeader !== undefined) {
      for (const entry of section.entries) {
        if (typeof entry.value === "string") activeHeader.values[entry.key] = entry.value;
        else activeHeader.invalid = true;
      }
      continue;
    }

    flushHeader();

    if (head === "build" && !section.isArray && sub === undefined) {
      for (const entry of section.entries) {
        if (entry.key === "base" && typeof entry.value === "string") {
          const normalized = normalizeSourceDir(entry.value);
          if (normalized === undefined) {
            reportError(collector, "unsupported-setting", `Netlify build.base ${JSON.stringify(entry.value)} is not a safe relative folder.`, entry.pos);
          } else {
            collector.build = { ...collector.build, baseDir: entry.value };
            collector.sourceDir = normalized;
            reportSemantic(
              collector,
              "build.base",
              entry.value,
              "Netlify `build.base` sets the repository working directory (mapped to `source` in mizzen.yml), not the URL `base` path.",
              entry.pos,
              "source",
              normalized,
            );
          }
        } else if (entry.key === "publish" && typeof entry.value === "string") {
          collector.build = { ...collector.build, publish: entry.value };
          reportSemantic(
            collector,
            "build.publish",
            entry.value,
            "Mizzen sets the output directory via `mizzen build --out <dir>` (default `dist`) rather than in `mizzen.yml`.",
            entry.pos,
          );
        } else if (entry.key === "command" && typeof entry.value === "string") {
          collector.build = { ...collector.build, command: entry.value };
          reportSemantic(
            collector,
            "build.command",
            entry.value,
            "Mizzen builds directly with `mizzen build` and has no build command hook in `mizzen.yml`.",
            entry.pos,
          );
        } else {
          reportError(collector, "unsupported-setting", `Netlify build.${entry.key} is not supported in static Mizzen config.`, entry.pos);
        }
      }
      continue;
    }

    if (head === "headers" && section.isArray && sub === undefined) {
      activeHeader = { values: {}, pos: section.pos, invalid: false };
      for (const entry of section.entries) {
        if (entry.key === "for" && typeof entry.value === "string") {
          activeHeader.forPath = entry.value;
        } else if (entry.key === "values" && typeof entry.value === "object" && !Array.isArray(entry.value)) {
          for (const [k, v] of Object.entries(entry.value)) {
            if (typeof v === "string") activeHeader.values[k] = v;
            else activeHeader.invalid = true;
          }
        } else {
          activeHeader.invalid = true;
        }
      }
      continue;
    }

    if (head === "redirects" && section.isArray && sub === undefined) {
      const map = new Map(section.entries.map((e) => [e.key, e]));
      const from = map.get("from")?.value;
      const to = map.get("to")?.value;
      const statusEntry = map.get("status");
      const forceEntry = map.get("force");
      const allowed = new Set(["from", "to", "status", "force"]);
      const hasUnsupportedKey = section.entries.some((e) => !allowed.has(e.key));
      const status = statusEntry?.value;
      const force = forceEntry?.value;

      if (
        hasUnsupportedKey ||
        typeof from !== "string" ||
        !literalPath(from) ||
        typeof to !== "string" ||
        (status !== undefined && !isSupportedRedirectStatus(status)) ||
        (force !== undefined && typeof force !== "boolean")
      ) {
        reportError(
          collector,
          "unsupported-rule",
          "Expected an unconditional Netlify redirect with literal `from`/`to` paths and a supported redirect status (301-308).",
          section.pos,
        );
        continue;
      }
      addRedirect(collector, from, to, base, section.pos, status as number | undefined, force as boolean | undefined);
      continue;
    }

    reportError(collector, "unsupported-setting", `Netlify section [${section.path.join(".")}] is not supported.`, section.pos);
  }
  flushHeader();
}

function readVercel(text: string, file: string, base: string, collector: Collector): void {
  let root: JsonNode;
  try {
    root = parseJsonWithPositions(text, file, true);
  } catch (error) {
    if (!(error instanceof JsonPositionError)) throw error;
    reportError(collector, "invalid-json", error.message, error.pos);
    return;
  }
  if (root.members === undefined) {
    reportError(collector, "invalid-json", "Expected a Vercel configuration object.", root.span);
    return;
  }

  for (const [key, node] of root.members) {
    const pos = node.keySpan ?? node.span;
    if (key === "$schema") continue;

    if (key === "buildCommand" && typeof node.value === "string") {
      collector.build = { ...collector.build, command: node.value };
      reportSemantic(collector, "buildCommand", node.value, "Mizzen builds directly with `mizzen build` and has no build command hook in `mizzen.yml`.", pos);
      continue;
    }
    if (key === "outputDirectory" && typeof node.value === "string") {
      collector.build = { ...collector.build, publish: node.value };
      reportSemantic(collector, "outputDirectory", node.value, "Mizzen sets the output directory via `mizzen build --out <dir>` (default `dist`) rather than in `mizzen.yml`.", pos);
      continue;
    }
    if (key === "framework" && typeof node.value === "string") {
      collector.build = { ...collector.build, framework: node.value };
      reportSemantic(collector, "framework", node.value, "Mizzen ignores Vercel framework presets and runs its own deterministic docs pipeline.", pos);
      continue;
    }
    if (key === "installCommand" && typeof node.value === "string") {
      collector.build = { ...collector.build, installCommand: node.value };
      reportSemantic(collector, "installCommand", node.value, "Mizzen does not run install commands from `mizzen.yml`.", pos);
      continue;
    }
    if (key === "devCommand" && typeof node.value === "string") {
      collector.build = { ...collector.build, devCommand: node.value };
      reportSemantic(collector, "devCommand", node.value, "Mizzen serves local previews with `mizzen dev` rather than a `devCommand` setting.", pos);
      continue;
    }
    if ((key === "cleanUrls" || key === "trailingSlash") && typeof node.value === "boolean") {
      reportSemantic(
        collector,
        key,
        node.value,
        "Mizzen always writes directory-style pretty URLs (`/page/` -> `page/index.html`) without `.html` extensions.",
        pos,
      );
      continue;
    }

    if (key === "headers") {
      if (node.items === undefined) {
        reportError(collector, "invalid-json", "Expected a Vercel `headers` array.", node.span);
        continue;
      }
      for (const item of node.items) {
        const sourceNode = member(item, "source");
        const headersNode = member(item, "headers");
        const has = member(item, "has");
        const missing = member(item, "missing");
        if (typeof sourceNode?.value !== "string" || headersNode?.items === undefined || has !== undefined || missing !== undefined) {
          reportError(collector, "unsupported-rule", "Expected an unconditional Vercel header rule with `source` and `headers` array.", item.span);
          continue;
        }
        const map: Record<string, string> = {};
        let valid = true;
        for (const h of headersNode.items) {
          const k = member(h, "key")?.value;
          const v = member(h, "value")?.value;
          if (typeof k === "string" && typeof v === "string") map[k] = v;
          else valid = false;
        }
        if (!valid) {
          reportError(collector, "unsupported-rule", "Expected string `key` and `value` pairs in Vercel header rule.", item.span);
          continue;
        }
        collector.headers.push({ source: sourceNode.value, headers: map, pos: item.span });
        reportSemantic(
          collector,
          "headers",
          { source: sourceNode.value, headers: map },
          "Mizzen does not configure arbitrary response headers in mizzen.yml (only `api.headers: true` emits `/api/*` `_headers`).",
          item.span,
        );
      }
      continue;
    }

    if (key === "redirects") {
      if (node.items === undefined) {
        reportError(collector, "invalid-json", "Expected a Vercel `redirects` array.", node.span);
        continue;
      }
      for (const item of node.items) {
        const keys = item.members?.keys();
        const permanent = item.members?.get("permanent");
        const statusCode = item.members?.get("statusCode");
        const source = member(item, "source")?.value;
        const destination = member(item, "destination")?.value;
        if (
          keys === undefined ||
          [...keys].some((k) => !["source", "destination", "permanent", "statusCode"].includes(k)) ||
          (permanent !== undefined && (typeof permanent.value !== "boolean" || statusCode !== undefined))
        ) {
          reportError(collector, "unsupported-rule", "Expected an unconditional Vercel redirect with at most one status field.", item.span);
          continue;
        }
        const status = statusCode === undefined ? (permanent === undefined ? undefined : permanent.value ? 308 : 307) : statusCode.value;
        if (typeof source !== "string" || !literalPath(source) || typeof destination !== "string" ||
            (status !== undefined && !isSupportedRedirectStatus(status))) {
          reportError(collector, "unsupported-rule", "Expected literal paths and a supported Vercel redirect status (301, 302, 303, 307, 308).", item.span);
          continue;
        }
        addRedirect(
          collector,
          source,
          destination,
          base,
          item.span,
          status ?? 308,
          true,
          `Vercel defaults permanent redirects to HTTP ${status ?? 308}; Mizzen emits static HTML redirect pages without HTTP status codes.`,
        );
      }
      continue;
    }

    reportError(collector, "unsupported-setting", `Vercel setting ${JSON.stringify(key)} is not supported in static Mizzen config.`, pos);
  }
}

/** Previews and translates a Netlify or Vercel configuration into `mizzen.yml` without network or file writes. */
export function previewHostingConfig(input: HostingConfigImportInput): HostingConfigImportResult {
  const collector = createCollector();
  const base = input.base ?? "";
  const validBase = base === "" || (literalPath(base) && !base.endsWith("/"));
  if (!validBase) {
    reportError(collector, "invalid-base", "Expected an empty base or a literal path with no trailing slash.", posAt(input.file, 1, 1));
  } else if (input.from === "netlify") {
    readNetlify(input.text, input.file, base, collector);
  } else {
    readVercel(input.text, input.file, base, collector);
  }

  collector.diagnostics.sort(
    (a, b) => (a.pos?.line ?? 0) - (b.pos?.line ?? 0) || (a.pos?.column ?? 0) - (b.pos?.column ?? 0) || byCodePoint(a.id, b.id),
  );
  collector.semanticDifferences.sort(
    (a, b) => a.pos.line - b.pos.line || a.pos.column - b.pos.column || byCodePoint(a.field, b.field),
  );

  const sortedRedirects: Record<string, string> = {};
  for (const key of Object.keys(collector.translatedRedirects).sort(byCodePoint)) {
    sortedRedirects[key] = collector.translatedRedirects[key]!;
  }

  const config = {
    ...(collector.sourceDir === undefined ? {} : { source: collector.sourceDir }),
    ...(validBase && base !== "" ? { base } : {}),
    redirects: sortedRedirects,
  };

  const yamlDoc: Record<string, unknown> = {};
  if (config.source !== undefined) yamlDoc.source = config.source;
  if (config.base !== undefined) yamlDoc.base = config.base;
  if (Object.keys(config.redirects).length > 0) yamlDoc.redirects = config.redirects;
  const contents = Object.keys(yamlDoc).length === 0 ? "{}\n" : stringifyYaml(yamlDoc, { lineWidth: 0 }).replace(/\r\n/g, "\n");

  const accuracy = accuracyReport(
    [{ source: input.file, blocks: [] }],
    [{ source: input.file, kind: "config", destination: "mizzen.yml" }],
    collector.diagnostics,
  );

  return {
    format: 1,
    provider: input.from,
    source: input.file,
    settings: {
      ...(Object.keys(collector.build).length === 0 ? {} : { build: collector.build }),
      ...(validBase && base !== "" ? { base } : {}),
      headers: collector.headers,
      redirects: collector.redirects,
    },
    config,
    semanticDifferences: collector.semanticDifferences,
    output: { path: "mizzen.yml", contents },
    diagnostics: collector.diagnostics,
    accuracy,
  };
}
