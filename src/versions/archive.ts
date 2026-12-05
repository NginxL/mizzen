import { stringify } from "yaml";
import type { Diagnostic, SourcePos } from "../contracts/index.ts";
import type {
  VersionArchiveBanner,
  VersionArchiveInput,
  VersionArchivePageInput,
  VersionArchiveRename,
  VersionArchiveResult,
  VersionArchiveRoute,
  VersionArchiveState,
  VersionArchiveVersionSummary,
} from "../contracts/version-archive.ts";
import { accuracyReport } from "../import/accuracy.ts";
import type { ImportMapping } from "../import/mapping.ts";
import { CURRENT_VERSION, VERSIONS_FILE } from "./routing.ts";

const VERSIONED_DOCS_RE = /^versioned_docs\/version-([^/]+)\/(.+)$/;
const MIZZEN_VERSION_RE = /^(v\d+(?:\.\d+){0,2})\/(.+)$/;
const VALID_BANNERS = new Set<VersionArchiveBanner>(["none", "unmaintained", "unreleased"]);

function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function posAt(file: string, line = 1, column = 1): SourcePos {
  return { file, line, column, endLine: line, endColumn: column };
}

function diagnostic(
  id: string,
  severity: "error" | "warning",
  message: string,
  pos: SourcePos,
  help?: string,
): Diagnostic {
  return { id, severity, message, pos, ...(help === undefined ? {} : { help }) };
}

function normalizeVersion(name: string): string {
  if (name === CURRENT_VERSION) return CURRENT_VERSION;
  const trimmed = name.replace(/^version-/, "");
  return /^v\d/.test(trimmed) ? trimmed : `v${trimmed}`;
}

function trimSlashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === "/") start++;
  while (end > start && value[end - 1] === "/") end--;
  return value.slice(start, end);
}

function normalizeSegment(value: string | undefined): string {
  if (value === undefined) return "";
  return trimSlashes(value);
}

function isValidBase(base: string): boolean {
  if (base === "") return true;
  return base.startsWith("/") && !base.endsWith("/") && !base.includes("//");
}

function isValidDestination(url: string): boolean {
  if (url.trim() === "") return false;
  return url.startsWith("/") || /^https?:\/\//i.test(url);
}

function prettyUrl(base: string, routeBasePath: string, versionSegment: string | null, innerPath: string, slug?: string): string {
  const cleanRoute = normalizeSegment(routeBasePath);
  const prefixParts = [base ? base.slice(1) : "", cleanRoute, versionSegment ?? ""].filter((s) => s.length > 0);
  const prefix = prefixParts.length === 0 ? "" : `/${prefixParts.join("/")}`;
  if (slug !== undefined && slug.trim() !== "") {
    const cleanSlug = trimSlashes(slug.trim());
    return cleanSlug === "" ? `${prefix}/` : `${prefix}/${cleanSlug}/`;
  }
  const withoutExt = innerPath.replace(/\.(?:mdx?|markdown)$/i, "");
  const cleanPage = withoutExt.replace(/(?:^|\/)(?:index|README)$/i, "");
  return cleanPage === "" ? `${prefix}/` : `${prefix}/${cleanPage}/`;
}

interface ParsedConfig {
  readonly docsPath: string;
  readonly routeBasePath?: string;
  readonly lastVersion?: string;
  readonly banners: ReadonlyMap<string, VersionArchiveBanner>;
}

function parseDocusaurusConfig(
  configFile: string,
  configText: string,
  diagnostics: Diagnostic[],
): ParsedConfig {
  const rawDocsPath = /\bpath\s*:\s*["']([^"']+)["']/.exec(configText)?.[1];
  const docsPath = rawDocsPath === undefined ? "docs" : trimSlashes(rawDocsPath);
  const routeBasePath = /\brouteBasePath\s*:\s*["']([^"']*)["']/.exec(configText)?.[1];
  const lastVersion = /\blastVersion\s*:\s*["']([^"']+)["']/.exec(configText)?.[1];
  const banners = new Map<string, VersionArchiveBanner>();

  const lines = configText.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    const brace = trimmed.indexOf("{");
    const colon = brace > 0 ? trimmed.lastIndexOf(":", brace) : -1;
    if (colon === -1) continue;
    const rawVer = trimmed.slice(0, colon).trim().replace(/^["']|["']$/g, "");
    if (rawVer === "" || /\s/.test(rawVer)) continue;
    const closeBrace = trimmed.indexOf("}", brace);
    const body = closeBrace === -1 ? trimmed.slice(brace + 1) : trimmed.slice(brace + 1, closeBrace);
    const bannerMatch = /\bbanner\s*:\s*["']([^"']+)["']/.exec(body);
    if (bannerMatch === null) continue;
    const bannerValue = bannerMatch[1]!;
    if (VALID_BANNERS.has(bannerValue as VersionArchiveBanner)) {
      banners.set(normalizeVersion(rawVer), bannerValue as VersionArchiveBanner);
    } else {
      diagnostics.push(
        diagnostic(
          "version-archive.unsupported-banner",
          "error",
          `Unsupported version banner "${bannerValue}" for "${rawVer}".`,
          posAt(configFile, i + 1, line.indexOf(bannerValue) + 1),
          'Use "none", "unmaintained", or "unreleased".',
        ),
      );
    }
  }

  return {
    docsPath,
    ...(routeBasePath === undefined ? {} : { routeBasePath }),
    ...(lastVersion === undefined ? {} : { lastVersion }),
    banners,
  };
}

function parseVersionsJson(
  file: string,
  text: string,
  diagnostics: Diagnostic[],
): { readonly versions: readonly string[]; readonly valid: boolean } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    diagnostics.push(
      diagnostic(
        "version-archive.invalid-versions",
        "error",
        `Malformed JSON in \`${file}\`; expected an array of version strings.`,
        posAt(file, 1, 1),
      ),
    );
    return { versions: [], valid: false };
  }
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== "string" || entry.trim() === "")) {
    diagnostics.push(
      diagnostic(
        "version-archive.invalid-versions",
        "error",
        `\`${file}\` must be a JSON array of non-empty version strings.`,
        posAt(file, 1, 1),
      ),
    );
    return { versions: [], valid: false };
  }
  return { versions: parsed, valid: true };
}

function applyRename(path: string, version: string | null, renames: readonly VersionArchiveRename[]): string {
  for (const rename of renames) {
    if (rename.version !== undefined && rename.version !== version) continue;
    if (rename.from === path) return rename.to;
  }
  return path;
}

interface ClassifiedPage {
  readonly input: VersionArchivePageInput;
  readonly version: string | null;
  readonly sourceName: string;
  readonly innerPath: string;
  readonly logicalPath: string;
}

function classifyPage(
  page: VersionArchivePageInput,
  docsPath: string,
  renames: readonly VersionArchiveRename[],
): ClassifiedPage | undefined {
  const normalizedFile = page.file.replace(/\\/g, "/").replace(/^\.\//, "");
  const docusaurusMatch = VERSIONED_DOCS_RE.exec(normalizedFile);
  if (docusaurusMatch !== null) {
    const sourceName = docusaurusMatch[1]!;
    const innerPath = docusaurusMatch[2]!;
    const version = normalizeVersion(sourceName);
    return { input: page, version, sourceName, innerPath, logicalPath: applyRename(innerPath, version, renames) };
  }

  const docsPrefix = `${docsPath}/`;
  if (normalizedFile.startsWith(docsPrefix)) {
    const rest = normalizedFile.slice(docsPrefix.length);
    const mizzenInDocs = MIZZEN_VERSION_RE.exec(rest);
    if (mizzenInDocs !== null) {
      const version = mizzenInDocs[1]!;
      const innerPath = mizzenInDocs[2]!;
      return { input: page, version, sourceName: version, innerPath, logicalPath: applyRename(innerPath, version, renames) };
    }
    return { input: page, version: null, sourceName: CURRENT_VERSION, innerPath: rest, logicalPath: applyRename(rest, null, renames) };
  }

  const mizzenRoot = MIZZEN_VERSION_RE.exec(normalizedFile);
  if (mizzenRoot !== null) {
    const version = mizzenRoot[1]!;
    const innerPath = mizzenRoot[2]!;
    return { input: page, version, sourceName: version, innerPath, logicalPath: applyRename(innerPath, version, renames) };
  }

  return undefined;
}

/**
 * Preview and plan a version archive migration without touching disk or network.
 *
 * Archived versions keep their versioned URLs and own canonical URLs, receive `unmaintained` banners, and map
 * equivalent-page links to the default version or to `missingEquivalentUrl` when no equivalent exists.
 */
export function previewVersionArchive(input: VersionArchiveInput): VersionArchiveResult {
  const diagnostics: Diagnostic[] = [];
  const mappings: ImportMapping[] = [];
  const base = input.base ?? "";

  if (!isValidBase(base)) {
    diagnostics.push(
      diagnostic(
        "version-archive.invalid-base",
        "error",
        `Invalid site base "${base}"; expected "" or "/segment" without a trailing slash.`,
        posAt(input.configFile ?? input.versionsFile ?? VERSIONS_FILE, 1, 1),
      ),
    );
  }

  if (!isValidDestination(input.missingEquivalentUrl)) {
    diagnostics.push(
      diagnostic(
        "version-archive.invalid-destination",
        "error",
        `Invalid missingEquivalentUrl "${input.missingEquivalentUrl}"; expected a root-relative path or http(s) URL.`,
        posAt(input.versionsFile ?? VERSIONS_FILE, 1, 1),
      ),
    );
  }

  const configFile = input.configFile ?? "docusaurus.config.js";
  const parsedConfig: ParsedConfig =
    input.configText !== undefined
      ? parseDocusaurusConfig(configFile, input.configText, diagnostics)
      : { docsPath: "docs", banners: new Map() };

  const routeBasePath = input.routeBasePath ?? parsedConfig.routeBasePath ?? "";
  const versionsFile = input.versionsFile ?? VERSIONS_FILE;
  const parsedVersions =
    input.versionsText !== undefined ? parseVersionsJson(versionsFile, input.versionsText, diagnostics) : { versions: [], valid: true };

  if (input.versionsText !== undefined && parsedVersions.valid) {
    mappings.push({ source: versionsFile, kind: "config", destination: VERSIONS_FILE });
  } else if (input.versionsText !== undefined) {
    mappings.push({ source: versionsFile, kind: "unsupported", reason: "invalid versions.json" });
  }

  const renames = input.renames ?? [];
  const classified: ClassifiedPage[] = [];
  for (const page of input.pages) {
    const entry = classifyPage(page, parsedConfig.docsPath, renames);
    if (entry === undefined) {
      const reason = "page is outside versioned_docs and configured docs folder";
      diagnostics.push(diagnostic("version-archive.unsupported-file", "warning", reason, posAt(page.file, 1, 1)));
      mappings.push({ source: page.file, kind: "unsupported", reason });
      continue;
    }
    classified.push(entry);
  }

  for (const extra of input.extraFiles ?? []) {
    const reason = "versioned sidebar or auxiliary file requires manual navigation migration";
    diagnostics.push(diagnostic("version-archive.unsupported-file", "warning", reason, posAt(extra.file, 1, 1)));
    mappings.push({ source: extra.file, kind: "unsupported", reason });
  }

  const normalizedList = parsedVersions.versions.map(normalizeVersion);
  const discoveredVersions = [...new Set(classified.map((c) => c.version).filter((v): v is string => v !== null))].sort(byCodePoint);

  const rawDefault = input.defaultVersion ?? parsedConfig.lastVersion ?? parsedVersions.versions[0] ?? discoveredVersions.at(-1) ?? CURRENT_VERSION;
  const defaultVersion = normalizeVersion(rawDefault);

  if (parsedVersions.valid && defaultVersion !== CURRENT_VERSION && !classified.some((c) => c.version === defaultVersion)) {
    diagnostics.push(
      diagnostic(
        "version-archive.default-missing",
        "error",
        `Default version "${defaultVersion}" has no pages in the archive source.`,
        posAt(versionsFile, 1, 1),
      ),
    );
  }

  const routePrefix = normalizeSegment(routeBasePath);
  const destPrefix = routePrefix === "" ? "" : `${routePrefix}/`;

  const destinationOf = (entry: ClassifiedPage): string =>
    entry.version === null ? `${destPrefix}${entry.innerPath}` : `${destPrefix}${entry.version}/${entry.innerPath}`;

  const defaultCanonicalByPath = new Map<string, string>();
  for (const entry of classified) {
    if (
      (defaultVersion === CURRENT_VERSION && entry.version === null) ||
      (defaultVersion !== CURRENT_VERSION && entry.version === defaultVersion)
    ) {
      const canonical = prettyUrl(base, routeBasePath, null, entry.innerPath, entry.input.slug);
      defaultCanonicalByPath.set(entry.logicalPath, canonical);
    }
  }

  const routes: VersionArchiveRoute[] = classified.map((entry) => {
    const state: VersionArchiveState =
      entry.version === null
        ? defaultVersion === CURRENT_VERSION
          ? "default"
          : "current"
        : entry.version === defaultVersion
          ? "default"
          : "old";

    const versionedUrl = prettyUrl(base, routeBasePath, entry.version, entry.innerPath, entry.input.slug);
    const canonicalUrl =
      state === "default" ? prettyUrl(base, routeBasePath, null, entry.innerPath, entry.input.slug) : versionedUrl;
    const url = state === "default" && entry.version === null ? canonicalUrl : versionedUrl;

    const defaultBanner: VersionArchiveBanner =
      state === "default" ? "none" : state === "current" ? "unreleased" : "unmaintained";
    const banner = parsedConfig.banners.get(entry.version ?? CURRENT_VERSION) ?? defaultBanner;

    const matched = defaultCanonicalByPath.get(entry.logicalPath);
    const equivalentStatus = state === "default" || matched !== undefined ? "matched" : "missing";
    const equivalentUrl = state === "default" ? canonicalUrl : matched ?? input.missingEquivalentUrl;

    const destination = destinationOf(entry);
    mappings.push({ source: entry.input.file, kind: "content", destination });

    if (equivalentStatus === "missing") {
      diagnostics.push(
        diagnostic(
          "version-archive.missing-equivalent",
          "warning",
          `Archived page "${entry.input.file}" has no equivalent in "${defaultVersion}"; linking to "${input.missingEquivalentUrl}".`,
          posAt(entry.input.file, 1, 1),
        ),
      );
    }

    return {
      source: entry.input.file,
      destination,
      version: entry.version,
      state,
      path: entry.logicalPath,
      url,
      canonicalUrl,
      banner,
      equivalentStatus,
      equivalentUrl,
      pos: posAt(entry.input.file, 1, 1),
    };
  });

  routes.sort((a, b) => {
    const av = a.version ?? "~";
    const bv = b.version ?? "~";
    return byCodePoint(av, bv) || byCodePoint(a.path, b.path) || byCodePoint(a.source, b.source);
  });

  const allVersions = [...new Set([...normalizedList, ...discoveredVersions])];
  const oldVersions = allVersions.filter((v) => v !== defaultVersion && v !== CURRENT_VERSION).sort(byCodePoint);

  const versionSummaries: VersionArchiveVersionSummary[] = [];
  const seenVersionKeys = new Set<string>();
  const addSummary = (version: string | null, sourceName: string, state: VersionArchiveState): void => {
    const key = version ?? CURRENT_VERSION;
    if (seenVersionKeys.has(key)) return;
    seenVersionKeys.add(key);
    const matching = routes.filter((r) => r.version === version);
    if (matching.length === 0 && version !== defaultVersion) return;
    const defaultBanner: VersionArchiveBanner =
      state === "default" ? "none" : state === "current" ? "unreleased" : "unmaintained";
    versionSummaries.push({
      version,
      sourceName,
      state,
      banner: parsedConfig.banners.get(key) ?? defaultBanner,
      pageCount: matching.length,
    });
  };

  if (defaultVersion === CURRENT_VERSION) {
    addSummary(null, CURRENT_VERSION, "default");
  } else {
    addSummary(defaultVersion, defaultVersion, "default");
  }
  for (const oldVer of oldVersions) addSummary(oldVer, oldVer, "old");
  if (defaultVersion !== CURRENT_VERSION && routes.some((r) => r.version === null)) {
    addSummary(null, CURRENT_VERSION, "current");
  }

  diagnostics.sort((a, b) => {
    const af = a.pos?.file ?? "";
    const bf = b.pos?.file ?? "";
    const al = a.pos?.line ?? 0;
    const bl = b.pos?.line ?? 0;
    const ac = a.pos?.column ?? 0;
    const bc = b.pos?.column ?? 0;
    return byCodePoint(af, bf) || al - bl || ac - bc || byCodePoint(a.id, b.id);
  });

  const versionsYmlContents = stringify({
    default: defaultVersion,
    old: oldVersions,
  });

  const manifestPayload = {
    format: 1 as const,
    defaultVersion,
    missingEquivalentUrl: input.missingEquivalentUrl,
    versions: versionSummaries,
    routes,
  };

  mappings.sort((a, b) => byCodePoint(a.source, b.source));

  return {
    format: 1,
    defaultVersion,
    missingEquivalentUrl: input.missingEquivalentUrl,
    versions: versionSummaries,
    routes,
    versionsYml: { path: VERSIONS_FILE, contents: versionsYmlContents },
    archiveManifest: {
      path: "_data/version-archives.json",
      contents: `${JSON.stringify(manifestPayload, null, 2)}\n`,
    },
    diagnostics,
    accuracy: accuracyReport([], mappings, diagnostics),
  };
}
