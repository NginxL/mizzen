/**
 * Importers for locked external exports: Notion, Confluence, GitBook, and ReadMe. A bundle is a folder holding
 * `bundle.json` plus the pinned page and asset bytes it names. The manifest is the whole input: it names every page,
 * block, asset, link, permission, and SHA-256, so an import reads only the folder and never the network. A missing,
 * inconsistent, or format-mismatched manifest is refused before anything is mapped.
 */
import { createHash } from "node:crypto";
import { basename, extname } from "node:path";
import { stringify } from "yaml";
import type { Diagnostic, SourcePos } from "../contracts/index.ts";
import { parseFrontMatter } from "../content/frontmatter.ts";
import type {
  ExternalAsset,
  ExternalBlock,
  ExternalBundle,
  ExternalFormat,
  ExternalOperation,
  ExternalPage,
  ExternalPermission,
  ExternalRedirect,
  ExternalVariant,
  ImportFile,
  ImportedAsset,
  ImportedConfig,
  ImportedPage,
  Importer,
  ImportSource,
} from "./contract.ts";
import { pageUrl } from "./mapping.ts";

/** The manifest at the root of every locked export. */
export const BUNDLE_FILE = "bundle.json";

/** The manifest version this reader knows. */
export const BUNDLE_VERSION = 1;

/** The external formats `mizzen import <name>` can select. */
export const EXTERNAL_FORMATS: readonly ExternalFormat[] = ["notion", "confluence", "gitbook", "readme"];

const FORMAT_NAMES: Readonly<Record<ExternalFormat, string>> = {
  notion: "Notion",
  confluence: "Confluence",
  gitbook: "GitBook",
  readme: "ReadMe",
};

/** The export's or a page's visibility, before it becomes front matter. */
type Visibility = "public" | "private" | readonly string[];

/** One position at line 1 of `file`. */
function at(file: string, line = 1): SourcePos {
  return { file, line, column: 1, endLine: line, endColumn: 1 };
}

/** A finding about the manifest or one page. */
function finding(
  id: string,
  severity: "error" | "warning",
  message: string,
  file = BUNDLE_FILE,
  line = 1,
  help?: string,
): Diagnostic {
  return { id, severity, message, pos: at(file, line), ...(help === undefined ? {} : { help }) };
}

/** A readable object, or `undefined` for anything else. */
function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A non-empty string. */
function text(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** A list of non-empty strings. */
function names(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length > 0 && value.every(text);
}

/** A bundle-relative path that stays inside the bundle and uses `/`. */
function safePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** SHA-256 as the lowercase hex the manifest records. */
function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** One source permission as the manifest may write it. */
function readPermission(value: unknown, problems: Diagnostic[], where: string): ExternalPermission | undefined {
  if (value === undefined) return undefined;
  const record = objectOf(value);
  if (record === undefined) {
    problems.push(finding("import.bundle-invalid", "error", `${where}: \`permissions\` must be an object.`));
    return undefined;
  }
  const visibility = record.visibility;
  if (visibility !== undefined && typeof visibility !== "string" && !(Array.isArray(visibility) && visibility.every((name) => typeof name === "string"))) {
    problems.push(finding("import.bundle-invalid", "error", `${where}: \`permissions.visibility\` must be a string or a list of strings.`));
    return undefined;
  }
  const audience = record.audience;
  if (audience !== undefined && !(Array.isArray(audience) && audience.every((name) => typeof name === "string"))) {
    problems.push(finding("import.bundle-invalid", "error", `${where}: \`permissions.audience\` must be a list of strings.`));
    return undefined;
  }
  return {
    ...(visibility === undefined ? {} : { visibility: visibility as string | readonly string[] }),
    ...(audience === undefined ? {} : { audience: audience as readonly string[] }),
  };
}

/** One block inventory entry. */
function readBlock(value: unknown, problems: Diagnostic[], where: string): ExternalBlock | undefined {
  const record = objectOf(value);
  if (record === undefined || !Number.isInteger(record.line) || (record.line as number) < 1 || !text(record.type)) {
    problems.push(finding("import.bundle-invalid", "error", `${where}: a block needs a positive \`line\` and a \`type\`.`));
    return undefined;
  }
  if (record.supported !== undefined && typeof record.supported !== "boolean") {
    problems.push(finding("import.bundle-invalid", "error", `${where}: a block's \`supported\` must be true or false.`));
    return undefined;
  }
  if (record.name !== undefined && typeof record.name !== "string") {
    problems.push(finding("import.bundle-invalid", "error", `${where}: a block's \`name\` must be a string.`));
    return undefined;
  }
  if (record.note !== undefined && typeof record.note !== "string") {
    problems.push(finding("import.bundle-invalid", "error", `${where}: a block's \`note\` must be a string.`));
    return undefined;
  }
  return {
    line: record.line as number,
    type: record.type,
    ...(record.supported === undefined ? {} : { supported: record.supported }),
    ...(record.name === undefined ? {} : { name: record.name }),
    ...(record.note === undefined ? {} : { note: record.note }),
  };
}

/** The manifest as its declared types, or `undefined` with every reason it is not. */
function readManifest(value: unknown, problems: Diagnostic[]): ExternalBundle | undefined {
  const record = objectOf(value);
  if (record === undefined) {
    problems.push(finding("import.bundle-invalid", "error", "bundle.json must hold one JSON object."));
    return undefined;
  }
  if (record.version !== BUNDLE_VERSION) {
    problems.push(
      finding(
        "import.bundle-version",
        "error",
        `bundle.json names version ${String(record.version)}; this importer reads version ${BUNDLE_VERSION}.`,
        BUNDLE_FILE,
        1,
        "Export the source with a manifest this version of Mizzen can read.",
      ),
    );
    return undefined;
  }
  if (typeof record.format !== "string" || !EXTERNAL_FORMATS.includes(record.format as ExternalFormat)) {
    problems.push(finding("import.bundle-format", "error", `bundle.json names format \`${String(record.format)}\`, which is not one of ${EXTERNAL_FORMATS.join(", ")}.`));
    return undefined;
  }
  if (!text(record.title)) {
    problems.push(finding("import.bundle-invalid", "error", "bundle.json needs a non-empty `title`."));
    return undefined;
  }
  if (record.url !== undefined && typeof record.url !== "string") {
    problems.push(finding("import.bundle-invalid", "error", "bundle.json's `url` must be a string."));
    return undefined;
  }
  const permissions = readPermission(record.permissions, problems, "bundle.json");
  if (record.permissions !== undefined && permissions === undefined) return undefined;

  if (!Array.isArray(record.pages)) {
    problems.push(finding("import.bundle-invalid", "error", "bundle.json needs a `pages` list."));
    return undefined;
  }
  const pages: ExternalPage[] = [];
  for (const [index, entry] of record.pages.entries()) {
    const page = objectOf(entry);
    const where = `bundle.json page ${index + 1}`;
    if (page === undefined || !text(page.path) || !safePath(page.path) || !/\.md$/i.test(page.path) || !text(page.title)) {
      problems.push(finding("import.bundle-invalid", "error", `${where}: a page needs a safe \`.md\` \`path\` and a \`title\`.`));
      return undefined;
    }
    const destination = page.destination;
    if (destination !== undefined && (!text(destination) || !safePath(destination))) {
      problems.push(finding("import.bundle-invalid", "error", `${where}: \`destination\` must be a safe path inside the generated project.`));
      return undefined;
    }
    for (const field of ["parent", "category"] as const) {
      if (page[field] !== undefined && typeof page[field] !== "string") {
        problems.push(finding("import.bundle-invalid", "error", `${where}: \`${field}\` must be a string.`));
        return undefined;
      }
    }
    const pagePermissions = readPermission(page.permissions, problems, where);
    if (page.permissions !== undefined && pagePermissions === undefined) return undefined;
    let blocks: ExternalBlock[] | undefined;
    if (page.blocks !== undefined) {
      if (!Array.isArray(page.blocks)) {
        problems.push(finding("import.bundle-invalid", "error", `${where}: \`blocks\` must be a list.`));
        return undefined;
      }
      blocks = [];
      for (const block of page.blocks) {
        const read = readBlock(block, problems, where);
        if (read === undefined) return undefined;
        blocks.push(read);
      }
    }
    const parent = typeof page.parent === "string" ? page.parent : undefined;
    const category = typeof page.category === "string" ? page.category : undefined;
    pages.push({
      path: page.path,
      title: page.title,
      ...(destination === undefined ? {} : { destination }),
      ...(parent === undefined ? {} : { parent }),
      ...(category === undefined ? {} : { category }),
      ...(pagePermissions === undefined ? {} : { permissions: pagePermissions }),
      ...(blocks === undefined ? {} : { blocks }),
    });
  }

  const assets: ExternalAsset[] = [];
  if (record.assets !== undefined) {
    if (!Array.isArray(record.assets)) {
      problems.push(finding("import.bundle-invalid", "error", "bundle.json's `assets` must be a list."));
      return undefined;
    }
    for (const [index, entry] of record.assets.entries()) {
      const asset = objectOf(entry);
      const where = `bundle.json asset ${index + 1}`;
      if (asset === undefined || !text(asset.path) || !safePath(asset.path)) {
        problems.push(finding("import.bundle-invalid", "error", `${where}: an asset needs a safe \`path\`.`));
        return undefined;
      }
      if (asset.kind !== undefined && !["image", "download", "embed", "file"].includes(String(asset.kind))) {
        problems.push(finding("import.bundle-invalid", "error", `${where}: \`kind\` must be image, download, embed, or file.`));
        return undefined;
      }
      const assetPermissions = readPermission(asset.permissions, problems, where);
      if (asset.permissions !== undefined && assetPermissions === undefined) return undefined;
      const kind = asset.kind as ExternalAsset["kind"] | undefined;
      assets.push({
        path: asset.path,
        ...(kind === undefined ? {} : { kind }),
        ...(assetPermissions === undefined ? {} : { permissions: assetPermissions }),
      });
    }
  }

  const links = [];
  if (record.links !== undefined) {
    if (!Array.isArray(record.links)) {
      problems.push(finding("import.bundle-invalid", "error", "bundle.json's `links` must be a list."));
      return undefined;
    }
    for (const entry of record.links) {
      const link = objectOf(entry);
      if (link === undefined || !text(link.from) || !text(link.to)) {
        problems.push(finding("import.bundle-invalid", "error", "bundle.json's links need `from` and `to` strings."));
        return undefined;
      }
      if (link.anchor !== undefined && typeof link.anchor !== "string") {
        problems.push(finding("import.bundle-invalid", "error", "bundle.json's link `anchor` must be a string."));
        return undefined;
      }
      if (link.text !== undefined && typeof link.text !== "string") {
        problems.push(finding("import.bundle-invalid", "error", "bundle.json's link `text` must be a string."));
        return undefined;
      }
      links.push({
        from: link.from,
        to: link.to,
        ...(link.anchor === undefined ? {} : { anchor: link.anchor }),
        ...(link.text === undefined ? {} : { text: link.text }),
      });
    }
  }

  const redirects: ExternalRedirect[] = [];
  if (record.redirects !== undefined) {
    if (!Array.isArray(record.redirects)) {
      problems.push(finding("import.bundle-invalid", "error", "bundle.json's `redirects` must be a list."));
      return undefined;
    }
    for (const entry of record.redirects) {
      const redirect = objectOf(entry);
      if (redirect === undefined || !text(redirect.from) || !text(redirect.to)) {
        problems.push(finding("import.bundle-invalid", "error", "bundle.json's redirects need `from` and `to` strings."));
        return undefined;
      }
      redirects.push({ from: redirect.from, to: redirect.to });
    }
  }

  const variants: ExternalVariant[] = [];
  if (record.variants !== undefined) {
    if (!Array.isArray(record.variants)) {
      problems.push(finding("import.bundle-invalid", "error", "bundle.json's `variants` must be a list."));
      return undefined;
    }
    for (const entry of record.variants) {
      const variant = objectOf(entry);
      if (variant === undefined || !text(variant.name)) {
        problems.push(finding("import.bundle-invalid", "error", "bundle.json's variants need a \`name\`."));
        return undefined;
      }
      if (variant.pages !== undefined && !Array.isArray(variant.pages)) {
        problems.push(finding("import.bundle-invalid", "error", "bundle.json's variant `pages` must be a list."));
        return undefined;
      }
      variants.push({
        name: variant.name,
        ...(variant.parent === undefined ? {} : { parent: String(variant.parent) }),
        ...(variant.pages === undefined ? {} : { pages: (variant.pages as unknown[]).map(String) }),
        ...(variant.note === undefined ? {} : { note: String(variant.note) }),
      });
    }
  }

  const operations: ExternalOperation[] = [];
  if (record.operations !== undefined) {
    if (!Array.isArray(record.operations)) {
      problems.push(finding("import.bundle-invalid", "error", "bundle.json's `operations` must be a list."));
      return undefined;
    }
    for (const entry of record.operations) {
      const operation = objectOf(entry);
      if (operation === undefined || !text(operation.id)) {
        problems.push(finding("import.bundle-invalid", "error", "bundle.json's operations need an \`id\`."));
        return undefined;
      }
      operations.push({
        id: operation.id,
        ...(operation.page === undefined ? {} : { page: String(operation.page) }),
        ...(operation.present === undefined ? {} : { present: operation.present === true }),
      });
    }
  }

  const hashes = objectOf(record.hashes);
  if (hashes === undefined) {
    problems.push(finding("import.bundle-invalid", "error", "bundle.json needs a `hashes` object keyed by file path."));
    return undefined;
  }
  const recorded: Record<string, string> = {};
  for (const [path, hash] of Object.entries(hashes)) {
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) {
      problems.push(finding("import.bundle-invalid", "error", `bundle.json's hash for \`${path}\` is not a lowercase SHA-256.`));
      return undefined;
    }
    recorded[path] = hash;
  }

  return {
    version: BUNDLE_VERSION,
    format: record.format as ExternalFormat,
    title: record.title,
    ...(record.url === undefined ? {} : { url: record.url }),
    ...(permissions === undefined ? {} : { permissions }),
    pages,
    ...(record.assets === undefined ? {} : { assets }),
    ...(record.links === undefined ? {} : { links }),
    ...(record.redirects === undefined ? {} : { redirects }),
    ...(record.variants === undefined ? {} : { variants }),
    ...(record.operations === undefined ? {} : { operations }),
    hashes: recorded,
  };
}

/** Checks the manifest against the bytes beside it and the format the command asked for. */
function validateBundle(source: ImportSource, bundle: ExternalBundle, format: ExternalFormat): Diagnostic[] {
  const problems: Diagnostic[] = [];
  if (bundle.format !== format) {
    problems.push(
      finding(
        "import.format",
        "error",
        `the bundle names format \`${bundle.format}\`, but \`mizzen import ${format}\` reads ${FORMAT_NAMES[format]} exports.`,
        BUNDLE_FILE,
        1,
        `Run \`mizzen import ${bundle.format}\` for this bundle.`,
      ),
    );
    return problems;
  }

  const declared = new Map<string, "page" | "asset">();
  const destinations = new Map<string, string>();
  const declare = (path: string, kind: "page" | "asset", destination?: string): void => {
    const owner = declared.get(path);
    if (owner !== undefined) {
      problems.push(finding("import.bundle-duplicate", "error", `bundle.json declares \`${path}\` twice.`));
      return;
    }
    declared.set(path, kind);
    const target = destination ?? path;
    const claimed = destinations.get(target);
    if (claimed !== undefined) {
      problems.push(finding("import.bundle-duplicate", "error", `\`${claimed}\` and \`${path}\` both map to \`${target}\`.`));
      return;
    }
    destinations.set(target, path);
  };

  for (const page of bundle.pages) {
    declare(page.path, "page", page.destination);
    if (!source.files.includes(page.path)) {
      problems.push(finding("import.bundle-missing-file", "error", `bundle.json names \`${page.path}\`, but the bundle has no such page.`));
      continue;
    }
    const hash = bundle.hashes[page.path];
    if (hash === undefined) {
      problems.push(finding("import.bundle-hash", "error", `bundle.json has no content hash for \`${page.path}\`.`));
    } else if (digest(source.bytes(page.path)) !== hash) {
      problems.push(
        finding(
          "import.hash-mismatch",
          "error",
          `\`${page.path}\` does not match its manifest hash; the bundle changed after it was locked.`,
          BUNDLE_FILE,
          1,
          "Export the page again and record its new hash, or restore the pinned file.",
        ),
      );
    }
  }
  for (const asset of bundle.assets ?? []) {
    declare(asset.path, "asset", undefined);
    if (!source.files.includes(asset.path)) {
      problems.push(finding("import.bundle-missing-file", "error", `bundle.json names \`${asset.path}\`, but the bundle has no such asset.`));
      continue;
    }
    const hash = bundle.hashes[asset.path];
    if (hash === undefined) {
      problems.push(finding("import.bundle-hash", "error", `bundle.json has no content hash for \`${asset.path}\`.`));
    } else if (digest(source.bytes(asset.path)) !== hash) {
      problems.push(
        finding("import.hash-mismatch", "error", `\`${asset.path}\` does not match its manifest hash; the bundle changed after it was locked.`),
      );
    }
  }

  for (const path of Object.keys(bundle.hashes)) {
    if (!declared.has(path)) {
      problems.push(finding("import.bundle-undeclared-hash", "error", `bundle.json holds a hash for \`${path}\`, which it does not declare.`));
    }
  }
  for (const path of source.files) {
    if (path !== BUNDLE_FILE && !declared.has(path)) {
      problems.push(
        finding(
          "import.bundle-undeclared",
          "error",
          `the bundle holds \`${path}\`, but bundle.json does not declare it; the bundle is inconsistent.`,
          path,
        ),
      );
    }
  }

  const pagePaths = new Set(bundle.pages.map((page) => page.path));
  for (const link of bundle.links ?? []) {
    if (!pagePaths.has(link.from)) {
      problems.push(finding("import.bundle-link", "error", `bundle.json's link starts at \`${link.from}\`, which is not a page.`));
    }
  }
  for (const redirect of bundle.redirects ?? []) {
    if (!pagePaths.has(redirect.to)) {
      problems.push(finding("import.bundle-redirect", "error", `redirect \`${redirect.from}\` names \`${redirect.to}\`, which is not a page.`));
    }
  }
  for (const operation of bundle.operations ?? []) {
    if (operation.page !== undefined && !pagePaths.has(operation.page)) {
      problems.push(finding("import.bundle-operation", "error", `operation \`${operation.id}\` names \`${operation.page}\`, which is not a page.`));
    }
  }
  return problems;
}

/** A manifest and its bytes, or the reasons it was refused. */
export interface ExternalBundleRead {
  readonly bundle?: ExternalBundle;
  readonly diagnostics: readonly Diagnostic[];
}

/** Reads `bundle.json` and refuses a missing, unreadable, or inconsistent export before anything is mapped. */
export function readExternalBundle(source: ImportSource, format: ExternalFormat): ExternalBundleRead {
  if (!source.files.includes(BUNDLE_FILE)) {
    return {
      diagnostics: [
        finding(
          "import.bundle-missing",
          "error",
          "the bundle has no bundle.json, so its pages, assets, permissions, and hashes are unknown.",
          BUNDLE_FILE,
          1,
          "Export the source with its manifest and keep bundle.json beside the pinned files.",
        ),
      ],
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(source.read(BUNDLE_FILE));
  } catch (error) {
    return {
      diagnostics: [
        finding("import.bundle-invalid", "error", `bundle.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`),
      ],
    };
  }
  const problems: Diagnostic[] = [];
  const bundle = readManifest(value, problems);
  if (bundle === undefined) return { diagnostics: problems };
  const invalid = validateBundle(source, bundle, format);
  return invalid.length === 0 ? { bundle, diagnostics: [] } : { diagnostics: invalid };
}

/** The value a source permission names, or `unknown` when it names no visibility this engine understands. */
function permissionValue(permission: ExternalPermission | undefined): Visibility | "unknown" | undefined {
  if (permission === undefined) return undefined;
  const value = permission.visibility;
  if (value === "public" || value === "private") return value;
  if (names(value)) return value;
  if (value === undefined && permission.audience !== undefined) return names(permission.audience) ? permission.audience : "unknown";
  return "unknown";
}

/** A role's visibility: its own permission, then the bundle's, and a default of public. */
function visibilityOf(
  permission: ExternalPermission | undefined,
  bundle: ExternalBundle,
): { readonly value: Visibility; readonly unknown: boolean } {
  const value = permissionValue(permission) ?? permissionValue(bundle.permissions) ?? "public";
  return value === "unknown" ? { value: "private", unknown: true } : { value, unknown: false };
}

/** The front matter value: a JSON string or flow sequence is valid YAML and never changes meaning. */
function visibilityYaml(value: Visibility): string {
  return JSON.stringify(value);
}

/** The pinned page text with its title and visibility in front matter. */
function pageText(source: ImportSource, page: ExternalPage, visibility: Visibility): string {
  const { body } = parseFrontMatter(source.read(page.path), page.path);
  const contents = ["---", `title: ${JSON.stringify(page.title)}`, `visibility: ${visibilityYaml(visibility)}`, "---", "", body.replace(/\r\n?/g, "\n")].join("\n");
  return contents.endsWith("\n") ? contents : `${contents}\n`;
}

/** A stable asset name: the digest makes a copied file identifiable and collision-free. */
function assetDestination(path: string, hash: string): string {
  const extension = extname(path).toLowerCase();
  const stem = basename(path).slice(0, basename(path).length - extname(path).length);
  const safe = stem.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "asset";
  return `assets/${hash.slice(0, 16)}-${safe}${extension}`;
}

/** One old address in the generated redirect map. */
function redirectPath(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

/** The generated site config: title, URL, and every redirect the source needs. */
function configText(bundle: ExternalBundle): string {
  const destinations = new Map(bundle.pages.map((page) => [page.path, page.destination ?? page.path]));
  const redirects: Record<string, string> = {};
  for (const redirect of [...(bundle.redirects ?? [])].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))) {
    const destination = destinations.get(redirect.to);
    if (destination !== undefined) redirects[redirectPath(redirect.from)] = pageUrl(destination);
  }
  const data: Record<string, unknown> = { title: bundle.title };
  if (bundle.url !== undefined) data.url = bundle.url;
  if (Object.keys(redirects).length > 0) data.redirects = redirects;
  return stringify(data);
}

/** The navigation the source's hierarchy describes, one level of groups, or `undefined` without a hierarchy. */
function navigationText(bundle: ExternalBundle): ImportedConfig | undefined {
  type Entry = { readonly title: string; readonly url: string };
  type Group = { readonly title: string; readonly children: Entry[] };
  const destinations = new Map(bundle.pages.map((page) => [page.path, page.destination ?? page.path]));
  const titles = new Map(bundle.pages.map((page) => [page.path, page.title]));
  const out: Array<Entry | Group> = [];
  const groups = new Map<string, Group>();
  let structured = false;
  for (const page of bundle.pages) {
    const destination = destinations.get(page.path);
    if (destination === undefined) continue;
    const entry: Entry = { title: page.title, url: pageUrl(destination) };
    const key = page.parent ?? page.category;
    if (key === undefined) {
      out.push(entry);
      continue;
    }
    structured = true;
    let group = groups.get(key);
    if (group === undefined) {
      group = { title: titles.get(key) ?? key, children: [] };
      groups.set(key, group);
      out.push(group);
    }
    group.children.push(entry);
  }
  return structured ? { contents: stringify({ main: out }) } : undefined;
}

/** One importer, reading the bundle its own format names. */
function importExternal(format: ExternalFormat, source: ImportSource) {
  const read = readExternalBundle(source, format);
  if (read.bundle === undefined) {
    return {
      files: [{ path: BUNDLE_FILE, kind: "config" as const }],
      pages: [],
      assets: [],
      config: { contents: `title: ${JSON.stringify(FORMAT_NAMES[format])} import\n` },
      diagnostics: read.diagnostics,
    };
  }
  const bundle = read.bundle;
  const diagnostics: Diagnostic[] = [];
  const files: ImportFile[] = [{ path: BUNDLE_FILE, kind: "config" }];
  const pages: ImportedPage[] = [];
  const declarations = new Map(bundle.pages.map((page) => [page.path, page]));

  for (const page of bundle.pages) {
    files.push({ path: page.path, kind: "content" });
    const visibility = visibilityOf(page.permissions, bundle);
    if (visibility.unknown) {
      diagnostics.push(
        finding(
          "import.visibility-unknown",
          "warning",
          `the source permission for \`${page.path}\` is not public, private, or an audience list; the page is private and needs a person.`,
          page.path,
        ),
      );
    }
    for (const block of page.blocks ?? []) {
      if (block.supported !== false) continue;
      const macro = block.type === "macro";
      const whats = macro ? `the macro \`${block.name ?? block.type}\`` : `the \`${block.type}\` block`;
      diagnostics.push(
        finding(
          macro ? "import.macro-unresolved" : "import.block-unsupported",
          "warning",
          `${whats} in \`${page.path}\` has no mapping; its text needs a person.${block.note === undefined ? "" : ` ${block.note}`}`,
          page.path,
          block.line,
        ),
      );
    }
    pages.push({
      source: page.path,
      destination: page.destination ?? page.path,
      contents: pageText(source, page, visibility.value),
    });
  }

  for (const link of bundle.links ?? []) {
    if (/^[a-z][a-z\d+.-]*:/i.test(link.to) || link.to.startsWith("//")) continue;
    if (!declarations.has(link.to) && !link.to.startsWith("#")) {
      diagnostics.push(
        finding("import.unresolved-link", "warning", `\`${link.to}\` names no page in the bundle; the link is left as written.`, link.from),
      );
    }
  }

  for (const variant of bundle.variants ?? []) {
    const first = variant.pages?.find((page) => declarations.has(page));
    diagnostics.push(
      finding(
        "import.variant",
        "warning",
        `the variant \`${variant.name}\`${variant.parent === undefined ? "" : ` builds from \`${variant.parent}\``}; its pages are imported once and variant-specific behavior needs a person.${variant.note === undefined ? "" : ` ${variant.note}`}`,
        first ?? BUNDLE_FILE,
      ),
    );
  }

  for (const operation of bundle.operations ?? []) {
    if (operation.present !== false) continue;
    diagnostics.push(
      finding(
        "import.operation-missing",
        "warning",
        `the operation \`${operation.id}\` has no definition in the export; its page is imported without it.`,
        operation.page ?? BUNDLE_FILE,
      ),
    );
  }

  const assets: ImportedAsset[] = [];
  for (const asset of bundle.assets ?? []) {
    const visibility = visibilityOf(asset.permissions, bundle);
    if (visibility.unknown) {
      diagnostics.push(
        finding(
          "import.visibility-unknown",
          "warning",
          `the source permission for \`${asset.path}\` is not understood; the asset is not copied.`,
          asset.path,
        ),
      );
    }
    if (visibility.unknown || visibility.value !== "public") {
      files.push({ path: asset.path, kind: "unsupported", reason: "the asset's source permission is not public" });
      diagnostics.push(
        finding(
          "import.asset-restricted",
          "warning",
          `\`${asset.path}\` is not public at the source; it is not copied, and a person must decide what to publish.`,
          asset.path,
        ),
      );
      continue;
    }
    const hash = bundle.hashes[asset.path] ?? "";
    files.push({ path: asset.path, kind: "asset" });
    assets.push({ source: asset.path, destination: assetDestination(asset.path, hash) });
  }

  const navigation = navigationText(bundle);
  return {
    files,
    pages,
    assets,
    config: { contents: configText(bundle) },
    ...(navigation === undefined ? {} : { navigation }),
    diagnostics,
  };
}

/** The importer `mizzen import <format>` selects for one external export format. */
export function externalImporter(format: ExternalFormat): Importer {
  return {
    name: format,
    description: `a locked ${FORMAT_NAMES[format]} export with bundle.json and pinned content`,
    import: (source) => importExternal(format, source),
  };
}

export const notionImporter = externalImporter("notion");
export const confluenceImporter = externalImporter("confluence");
export const gitbookImporter = externalImporter("gitbook");
export const readmeImporter = externalImporter("readme");

/** The external importers the command ships, in usage order. */
export const EXTERNAL_IMPORTERS: readonly Importer[] = [
  notionImporter,
  confluenceImporter,
  gitbookImporter,
  readmeImporter,
];
