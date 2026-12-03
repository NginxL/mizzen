/**
 * The local authoring studio (#1874-#1913).
 *
 * A session is local data: it pins a root, an identity, a policy, and the hash of every file the policy permits.
 * Nothing here opens a socket, opens a pull request, merges, or deploys. A caller reads a block by its exact source
 * span, saves through the existing span-preserving patch writer, and builds a local preview.
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { parseDocument, stringify } from "yaml";
import type { ErrorObject } from "ajv";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import { basename, dirname, join, posix, relative, resolve, sep } from "node:path";
import { blocksOf } from "../blocks/parse.ts";
import { parseFrontMatter } from "../content/frontmatter.ts";
import { parseMarkdown } from "../markdown/parse.ts";
import { discover, type DiscoveredFile } from "../content/discover.ts";
import { loadConfig } from "../config/load.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { lineIndex, spanOf } from "../data/positions.ts";
import { applyPatch, EditFileError, hashSource, PatchError, writeFilePatches } from "../edits/patch.ts";
import { buildModel } from "../model/build.ts";
import { build } from "../pipeline/build.ts";
import { unifiedDiff } from "../diff/unified.ts";
import { pathMatches, sitePathProblem } from "../permissions/match.ts";
import { decideAccess } from "../permissions/evaluate.ts";
import { accessPolicyFingerprint } from "../permissions/policy.ts";
import type { Diagnostic, Page } from "../contracts/index.ts";
import type {
  StudioAsset,
  StudioAssetEdit,
  StudioAssetResult,
  StudioBlockRef,
  StudioCollection,
  StudioBlockEdit,
  StudioBlockRead,
  StudioBlockRequest,
  StudioConflict,
  StudioFrontMatterEdit,
  StudioFrontMatterField,
  StudioFrontMatterRead,
  StudioListing,
  StudioPage,
  StudioPreview,
  StudioPreviewRequest,
  StudioPreviewResult,
  StudioPublishProposal,
  StudioPublishRequest,
  StudioReceipt,
  StudioSaveResult,
  StudioSession,
  StudioSnapshot,
  StudioStartOptions,
} from "../contracts/authoring-studio.ts";
import { StudioError } from "../contracts/authoring-studio.ts";
export { StudioError };

/** Compares by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The source folder's path relative to the site root, with `/` separators. */
function sourcePrefixOf(root: string, source: string): string {
  const value = relative(root, resolve(root, source)).split(sep).join("/");
  return value === "" || value === "." ? "" : value;
}

/** A discovered file's path relative to the site root. */
function sitePathOf(prefix: string, path: string): string {
  return prefix === "" ? path : posix.join(prefix, path);
}

/** True when the policy's write paths cover `path`; the studio lists only what it may later edit. */
export function studioPathAllowed(session: Pick<StudioSession, "policy">, path: string): boolean {
  return session.policy.write.paths.some((pattern) => pathMatches(pattern, path));
}

/** Every discovered file the policy permits, sorted by site path. */
export async function studioFiles(session: Pick<StudioSession, "root" | "policy">): Promise<readonly DiscoveredFile[]> {
  const loaded = loadConfig(session.root);
  const sourceDir = resolve(session.root, loaded.config.source);
  const prefix = sourcePrefixOf(session.root, loaded.config.source);
  const options = {
    ...(loaded.config.include === undefined ? {} : { include: loaded.config.include }),
    ...(loaded.config.exclude === undefined ? {} : { exclude: loaded.config.exclude }),
  };
  const files = await discover(sourceDir, options);
  return files
    .map((file) => ({ ...file, path: sitePathOf(prefix, file.path) }))
    .filter((file) => studioPathAllowed(session, file.path))
    .sort((a, b) => byCodePoint(a.path, b.path));
}

/** The hash of every permitted file as it is now, and the one id that names that snapshot. */
export async function studioSnapshot(
  session: Pick<StudioSession, "root" | "policy">,
): Promise<{ snapshot: StudioSnapshot; baseline: Readonly<Record<string, string>>; files: readonly DiscoveredFile[] }> {
  const files = await studioFiles(session);
  const hashes: Record<string, string> = {};
  const baseline: Record<string, string> = {};
  for (const file of files) {
    const text = await readFile(join(session.root, file.path), "utf8");
    baseline[file.path] = text;
    hashes[file.path] = sha256(text);
  }
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(hashes).sort(byCodePoint)) sorted[key] = hashes[key]!;
  return {
    snapshot: { id: sha256(canonicalJson(sorted)), files: sorted },
    baseline,
    files,
  };
}

/** The reader-facing list of `<root>/theme` unless the caller named one. */
function themeRootOf(root: string, themeRoot: string | undefined): string {
  return themeRoot === undefined ? join(root, "theme") : resolve(themeRoot);
}

/** Starts a local session. It reads files, but it never opens a network listener. */
export async function startStudioSession(options: StudioStartOptions): Promise<StudioSession> {
  const root = resolve(options.root);
  if (options.identity.agent.trim() === "" || options.identity.client.trim() === "" || options.identity.credential.trim() === "") {
    throw new StudioError("studio.invalid-input", "A studio session needs an agent, a client, and a credential reference.");
  }
  if (!options.policy.capabilities.read) {
    throw new StudioError("studio.invalid-input", "A studio session needs the read capability.");
  }
  const snapshot = await studioSnapshot({ root, policy: options.policy });
  const id = `studio-${createHash("sha256")
    .update(`${options.identity.agent}\n${options.identity.client}\n${options.identity.credential}\n${root}`)
    .digest("hex")}`;
  return {
    version: 1,
    id,
    root,
    identity: options.identity,
    policy: options.policy,
    snapshot: snapshot.snapshot,
    baseline: snapshot.baseline,
    listener: { host: "127.0.0.1", port: options.port ?? 0, exposed: false },
    approvals: options.approvals ?? [],
    themeRoot: themeRootOf(root, options.themeRoot),
    out: options.out === undefined ? join(root, ".mizzen", "studio", "preview") : resolve(options.out),
    defaultLayout: options.defaultLayout ?? "doc",
  };
}

/** The blocks of one Markdown source, read from the source itself so a listing never depends on a lock file. */
export async function blocksInSource(source: string, file: string): Promise<readonly StudioBlockRef[]> {
  const front = parseFrontMatter(source, file);
  const tree = await parseMarkdown(front.body, front.bodyLine);
  return blocksOf({ file, tree, markdown: front.body, bodyLine: front.bodyLine }).blocks.map((block) => ({
    id: block.id,
    source: block.pos.file,
    span: block.pos,
    fingerprint: block.fingerprint ?? "",
  }));
}

/** The page a URL or source path names, or `undefined`. */
export async function studioPage(session: StudioSession, page: string): Promise<{ page: Page; source: string } | undefined> {
  const { site } = await buildModel(session.root);
  const match = site.pages.find((candidate) => candidate.url === page || candidate.source.file === page);
  if (match === undefined || !studioPathAllowed(session, match.source.file)) return undefined;
  return { page: match, source: match.source.file };
}

/** Every page, collection, and asset the policy permits, with its current snapshot. */
export async function listStudio(session: StudioSession): Promise<StudioListing> {
  const { site } = await buildModel(session.root);
  const current = await studioSnapshot(session);
  const pages: StudioPage[] = [];
  for (const page of site.pages) {
    if (!studioPathAllowed(session, page.source.file) || !readAllowed(session, page.source.file, page.url)) continue;
    pages.push({
      url: page.url,
      source: page.source.file,
      title: page.title,
      kind: page.kind,
      collections: page.record === undefined ? [] : [page.record.collection],
      state: page.frontMatter.published === false ? "draft" : "published",
      blocks: page.kind === "doc" ? await blocksInSource(current.baseline[page.source.file] ?? "", page.source.file) : [],
    });
  }
  pages.sort((a, b) => byCodePoint(a.url, b.url) || byCodePoint(a.source, b.source));

  const collections: StudioCollection[] = [];
  for (const collection of Object.values(site.collections)) {
    if (!studioPathAllowed(session, collection.source)) continue;
    collections.push({
      name: collection.name,
      source: collection.source,
      records: collection.records.length,
      pages: site.pages
        .filter((page) => page.record?.collection === collection.name)
        .map((page) => page.url)
        .sort(byCodePoint),
    });
  }
  collections.sort((a, b) => byCodePoint(a.name, b.name));

  const assets: StudioAsset[] = [];
  for (const file of current.files) {
    if (file.kind !== "asset") continue;
    const bytes = await readFile(join(session.root, file.path));
    assets.push({ path: file.path, size: bytes.byteLength, sha256: sha256(bytes) });
  }
  assets.sort((a, b) => byCodePoint(a.path, b.path));
  return { version: 1, snapshot: current.snapshot, pages, collections, assets };
}

/** True when two spans name exactly the same file and range. */
function sameSpan(a: { readonly file: string; readonly line: number; readonly column: number; readonly endLine: number; readonly endColumn: number }, b: typeof a): boolean {
  return a.file === b.file && a.line === b.line && a.column === b.column && a.endLine === b.endLine && a.endColumn === b.endColumn;
}

/** Reads one block by id, with the exact current file, span, fingerprint, and text. */
export async function readStudioBlock(session: StudioSession, request: StudioBlockRequest): Promise<StudioBlockRead> {
  const current = await studioSnapshot(session);
  const found = await studioPage(session, request.page);
  if (found === undefined) {
    return { version: 1, snapshot: current.snapshot.id, status: "removed", reason: "The page is not in the permitted site." };
  }
  if (!readAllowed(session, found.source, found.page.url)) {
    return { version: 1, snapshot: current.snapshot.id, status: "removed", reason: "The policy does not allow this page." };
  }
  const text = current.baseline[found.source];
  if (text === undefined) {
    return { version: 1, snapshot: current.snapshot.id, status: "removed", reason: "The page source is outside the permitted files." };
  }
  const block = (await blocksInSource(text, found.source)).find((candidate) => candidate.id === request.block);
  if (block === undefined) {
    return { version: 1, snapshot: current.snapshot.id, status: "removed", reason: `The block ${request.block} is no longer in ${found.source}.` };
  }
  const context = {
    version: 1 as const,
    session: session.id,
    snapshot: current.snapshot.id,
    page: found.page.url,
    source: found.source,
    block: block.id,
    span: block.span,
    fingerprint: block.fingerprint,
    markdown: sliceBlock(text, block),
  };
  if (request.expectedFingerprint !== undefined && request.expectedFingerprint !== block.fingerprint) {
    return { version: 1, snapshot: current.snapshot.id, status: "stale", reason: "The block text changed since it was read.", context };
  }
  if (request.expectedSpan !== undefined && !sameSpan(request.expectedSpan, block.span)) {
    return { version: 1, snapshot: current.snapshot.id, status: "stale", reason: "The block span moved since it was read.", context };
  }
  return { version: 1, snapshot: current.snapshot.id, status: "fresh", context };
}

/** The exact text a block's inclusive source span covers. */
function sliceBlock(source: string, block: StudioBlockRef): string {
  const lines = source.split("\n");
  const first = lines[block.span.line - 1] ?? "";
  if (block.span.endLine === block.span.line) return first.slice(block.span.column - 1, block.span.endColumn);
  const last = lines[block.span.endLine - 1] ?? "";
  const middle = lines.slice(block.span.line, block.span.endLine - 1);
  return [first.slice(block.span.column - 1), ...middle, last.slice(0, block.span.endColumn)].join("\n");
}

/** The current source of one permitted page, and the page model that names it. */
async function pageSource(session: StudioSession, page: string): Promise<{ source: string; text: string; url: string } | undefined> {
  const found = await studioPage(session, page);
  if (found === undefined) return undefined;
  try {
    return { source: found.source, text: await readFile(join(session.root, found.source), "utf8"), url: found.page.url };
  } catch {
    return undefined;
  }
}

/** The current block of a page, when it still exists. */
async function blockAt(session: StudioSession, page: string, block: string): Promise<{ source: string; url: string; text: string; current: StudioBlockRef; markdown: string } | undefined> {
  const loaded = await pageSource(session, page);
  if (loaded === undefined) return undefined;
  const current = (await blocksInSource(loaded.text, loaded.source)).find((candidate) => candidate.id === block);
  if (current === undefined) return undefined;
  return { ...loaded, current, markdown: sliceBlock(loaded.text, current) };
}

/** The external change that makes one planned edit unsafe, or `undefined` when the base is still current. */
export async function detectStudioConflict(session: StudioSession, edit: StudioBlockEdit): Promise<StudioConflict | undefined> {
  const current = await blockAt(session, edit.page, edit.block);
  if (current === undefined) {
    return { kind: "removed", source: edit.page, block: edit.block };
  }
  if (hashSource(current.text) !== edit.sourceHash) {
    return {
      kind: "external-change",
      source: current.source,
      expected: edit.sourceHash,
      actual: hashSource(current.text),
      block: edit.block,
      span: current.current.span,
      current: current.markdown,
    };
  }
  return undefined;
}

/** Saves exactly the block's span through the span-preserving patch writer. A changed base is refused, never overwritten. */
export async function editStudioBlock(session: StudioSession, edit: StudioBlockEdit): Promise<StudioSaveResult> {
  const conflict = await detectStudioConflict(session, edit);
  if (conflict !== undefined) {
    return {
      version: 1,
      status: "stale",
      reason: conflict.kind === "removed" ? "The block or page is gone; read it again." : "The source changed after it was read; resolve the conflict first.",
      conflict,
    };
  }
  const current = await blockAt(session, edit.page, edit.block);
  if (current === undefined) {
    return { version: 1, status: "stale", reason: "The block or page is gone; read it again.", conflict: { kind: "removed", source: edit.page, block: edit.block } };
  }
  const decision = writeDecision(session, current.source, current.url, edit.block);
  if (!decision.allowed) {
    return { version: 1, status: "denied", reason: decision.reason, path: current.source };
  }
  const replacement = edit.replacement;
  let after: string;
  try {
    after = applyPatch(
      current.text,
      {
        span: current.current.span,
        expected: edit.expected,
        replacement,
        beforeHash: edit.sourceHash,
      },
      { requireExpected: true, requireHash: true },
    );
  } catch (error) {
    const detail = error instanceof PatchError ? error.message : error instanceof Error ? error.message : String(error);
    return {
      version: 1,
      status: "stale",
      reason: detail,
      conflict: {
        kind: "external-change",
        source: current.source,
        expected: edit.sourceHash,
        actual: hashSource(current.text),
        block: edit.block,
        span: current.current.span,
        current: current.markdown,
      },
    };
  }
  const beforeHash = hashSource(current.text);
  const afterHash = hashSource(after);
  if (beforeHash === afterHash) {
    return { version: 1, status: "unchanged", reason: "The replacement is the current text.", path: current.source, beforeHash, afterHash };
  }
  try {
    await writeFilePatches(
      session.root,
      [{
        file: current.source,
        patches: [{
          span: current.current.span,
          expected: edit.expected,
          replacement,
          beforeHash: edit.sourceHash,
        }],
      }],
      { requireExpected: true, requireHash: true },
    );
  } catch (error) {
    const detail = error instanceof EditFileError || error instanceof PatchError ? error.message : error instanceof Error ? error.message : String(error);
    return {
      version: 1,
      status: "stale",
      reason: detail,
      conflict: { kind: "external-change", source: current.source, expected: edit.sourceHash, actual: beforeHash, block: edit.block, span: current.current.span, current: current.markdown },
    };
  }
  const updated = await readStudioBlock(session, { page: current.url, block: edit.block });
  return {
    version: 1,
    status: "saved",
    reason: "The selected span was replaced and every other byte was kept.",
    path: current.source,
    beforeHash,
    afterHash,
    receipt: receiptOf(session, "save-block", current.source, beforeHash, afterHash),
    ...(updated.context === undefined ? {} : { block: updated.context }),
  };
}

// ajv is CommonJS: its default export is the class at run time, but its types name it.
const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const frontMatterSchema = JSON.parse(
  readFileSync(new URL("../../schema/front-matter.schema.json", import.meta.url), "utf8"),
) as {
  readonly properties?: Readonly<Record<string, { readonly type?: string; readonly description?: string }>>;
  readonly required?: readonly string[];
};
const validateFrontMatter = new Ajv2020({ strict: true, allErrors: true }).compile(frontMatterSchema);

/** The YAML slice between the front matter fences, with the 1-based file line its first line sits on. */
function yamlSliceOf(source: string): { readonly yaml: string; readonly startLine: number } {
  const lines = source.replace(/^\uFEFF/, "").split(/(?<=\n)/);
  if (lines.length === 0 || !/^---[ \t]*\r?\n?$/.test(lines[0] ?? "")) return { yaml: "", startLine: 0 };
  for (let index = 1; index < lines.length; index += 1) {
    if (/^(---|\.\.\.)[ \t]*\r?\n?$/.test(lines[index] ?? "")) {
      return { yaml: lines.slice(1, index).join(""), startLine: 2 };
    }
  }
  return { yaml: "", startLine: 0 };
}

/** The positioned diagnostics an Ajv finding produces inside the YAML front matter. */
function frontMatterDiagnostics(file: string, source: string, data: Readonly<Record<string, unknown>>): readonly Diagnostic[] {
  const found: Diagnostic[] = [];
  const slice = yamlSliceOf(source);
  const doc = parseDocument(slice.yaml);
  const index = lineIndex(slice.yaml);
  const fallbackLine = Math.max(1, slice.startLine);
  if (validateFrontMatter(data)) return found;
  for (const error of validateFrontMatter.errors ?? []) {
    const node = error.instancePath === "" ? doc.contents : doc.getIn(error.instancePath.split("/").filter(Boolean), true);
    const range = node !== null && typeof node === "object" && "range" in node
      ? (node as { readonly range?: readonly [number, number] | null }).range
      : undefined;
    const pos = range === undefined || range === null
      ? { file, line: fallbackLine, column: 1, endLine: fallbackLine, endColumn: 1 }
      : (() => {
          const shifted = spanOf(index, file, range[0], range[1]);
          return {
            file,
            line: shifted.startLine + Math.max(0, slice.startLine - 1),
            column: shifted.startColumn,
            endLine: shifted.endLine + Math.max(0, slice.startLine - 1),
            endColumn: shifted.endColumn,
          };
        })();
    found.push({
      id: "studio.front-matter",
      severity: "error",
      message: `${error.instancePath === "" ? "The front matter" : error.instancePath} ${error.message ?? "is invalid"}.`,
      pos,
      help: "Fix the value to match schema/front-matter.schema.json.",
    });
  }
  return found;
}

/** The declared fields and positioned findings of one page's front matter. */
export async function readStudioFrontMatter(session: StudioSession, page: string): Promise<StudioFrontMatterRead> {
  const loaded = await pageSource(session, page);
  if (loaded === undefined) throw new StudioError("studio.unknown-page", `The page ${page} is not in the permitted site.`);
  const front = parseFrontMatter(loaded.text, loaded.source);
  const diagnostics = [
    ...front.diagnostics,
    ...frontMatterDiagnostics(loaded.source, loaded.text, front.data),
  ];
  const fields = Object.entries(frontMatterSchema.properties ?? {})
    .map(([name, schema]): StudioFrontMatterField => {
      const value = front.data[name];
      return {
        name,
        type: schema.type ?? "unknown",
        required: (frontMatterSchema.required ?? []).includes(name),
        ...(schema.description === undefined ? {} : { description: schema.description }),
        ...(value === undefined ? {} : { value }),
      };
    })
    .sort((a, b) => byCodePoint(a.name, b.name));
  return {
    version: 1,
    snapshot: (await studioSnapshot(session)).snapshot.id,
    page: loaded.url,
    source: loaded.source,
    sourceHash: sha256(loaded.text),
    data: front.data as StudioFrontMatterRead["data"],
    fields,
    diagnostics,
  };
}

/** The serialized front matter with deterministic ordering and no line wrapping. */
function renderFrontMatter(values: Readonly<Record<string, unknown>>): string {
  const yaml = stringify(values, { lineWidth: 0 });
  return yaml.endsWith("\n") ? yaml : `${yaml}\n`;
}

/** Replaces only the YAML fence contents, or prepends a fence when the page has none. */
function withFrontMatter(source: string, yaml: string): string {
  const lines = source.split(/(?<=\n)/);
  if (lines.length > 0 && /^---[ \t]*\r?\n?$/.test(lines[0] ?? "")) {
    for (let index = 1; index < lines.length; index += 1) {
      if (/^(---|\.\.\.)[ \t]*\r?\n?$/.test(lines[index] ?? "")) {
        return [lines[0], ...linesAt(yaml), ...lines.slice(index)].join("");
      }
    }
  }
  return `---\n${yaml}---\n${source}`;
}

/** Splits a serialized YAML value into lines that keep their line terminators. */
function linesAt(yaml: string): string[] {
  return yaml.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** Validates the front matter schema before writing; an invalid value never replaces the healthy source. */
export async function editStudioFrontMatter(session: StudioSession, edit: StudioFrontMatterEdit): Promise<StudioSaveResult> {
  const loaded = await pageSource(session, edit.page);
  if (loaded === undefined) {
    return { version: 1, status: "stale", reason: "The page is gone; read it again.", conflict: { kind: "removed", source: edit.page } };
  }
  const decision = writeDecision(session, loaded.source, loaded.url, undefined);
  if (!decision.allowed) return { version: 1, status: "denied", reason: decision.reason, path: loaded.source };
  const beforeHash = sha256(loaded.text);
  if (beforeHash !== edit.sourceHash) {
    return {
      version: 1,
      status: "stale",
      reason: "The source changed after it was read; resolve the conflict first.",
      conflict: { kind: "external-change", source: loaded.source, expected: edit.sourceHash, actual: beforeHash },
    };
  }
  const problems = frontMatterDiagnostics(loaded.source, withFrontMatter(loaded.text, renderFrontMatter(edit.values)), edit.values);
  if (problems.length > 0) {
    return { version: 1, status: "invalid", reason: "The front matter does not satisfy schema/front-matter.schema.json.", diagnostics: problems };
  }
  const after = withFrontMatter(loaded.text, renderFrontMatter(edit.values));
  await writeFile(join(session.root, loaded.source), after, "utf8");
  return {
    version: 1,
    status: "saved",
    reason: "The front matter was validated and saved; the body is unchanged.",
    path: loaded.source,
    beforeHash,
    afterHash: sha256(after),
    receipt: receiptOf(session, "save-front-matter", loaded.source, beforeHash, sha256(after)),
  };
}

/** Asset types the studio accepts, with the maximum size in bytes. */
const ASSET_TYPES: Readonly<Record<string, string>> = {
  ".svg": "svg",
  ".png": "png",
  ".jpg": "jpeg",
  ".jpeg": "jpeg",
  ".gif": "gif",
  ".webp": "webp",
  ".avif": "avif",
  ".ico": "ico",
  ".pdf": "pdf",
  ".woff": "woff",
  ".woff2": "woff2",
  ".ttf": "ttf",
  ".otf": "otf",
  ".css": "text",
  ".js": "text",
  ".json": "text",
  ".txt": "text",
};
const MAX_ASSET_BYTES = 10 * 1024 * 1024;

/** True when the bytes look like the type the extension names; text types are checked for NUL bytes. */
function assetBytesMatch(type: string, bytes: Uint8Array): boolean {
  const head = Array.from(bytes.slice(0, 16));
  const ascii = (start: number, end: number): string => String.fromCharCode(...head.slice(start, end));
  switch (type) {
    case "svg": {
      const text = new TextDecoder().decode(bytes.slice(0, 512)).trimStart();
      return text.startsWith("<svg") || (text.startsWith("<?xml") && text.includes("<svg"));
    }
    case "png":
      return head[0] === 0x89 && ascii(1, 4) === "PNG";
    case "jpeg":
      return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case "gif":
      return ascii(0, 4) === "GIF8";
    case "webp":
      return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
    case "avif":
      return ascii(4, 8) === "ftyp" && ascii(8, 12).startsWith("avif");
    case "ico":
      return head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0;
    case "pdf":
      return ascii(0, 4) === "%PDF";
    case "woff":
      return ascii(0, 4) === "wOFF";
    case "woff2":
      return ascii(0, 4) === "wOF2";
    case "ttf":
      return head[0] === 0 && head[1] === 1 && head[2] === 0 && head[3] === 0;
    case "otf":
      return ascii(0, 4) === "OTTO";
    default:
      return bytes.every((byte) => byte !== 0);
  }
}

/** One existing ancestor of `path`, from the deepest upward, or `undefined` when none exists. */
async function existingAncestor(path: string): Promise<string | undefined> {
  let current = path;
  for (;;) {
    try {
      await stat(current);
      return current;
    } catch {
      const parent = dirname(current);
      if (parent === current) return undefined;
      current = parent;
    }
  }
}

/** True only when the real path of the nearest existing ancestor stays inside the real site root. */
async function assetInsideRoot(root: string, path: string): Promise<boolean> {
  const realRoot = await realpath(root);
  const ancestor = await existingAncestor(dirname(path));
  if (ancestor === undefined) return false;
  const realAncestor = await realpath(ancestor);
  const inside = relative(realRoot, realAncestor);
  return inside === "" || (inside !== ".." && !inside.startsWith(`..${sep}`));
}

/** Adds one validated asset; an existing file is replaced only when the caller explicitly says so. */
export async function addStudioAsset(session: StudioSession, edit: StudioAssetEdit): Promise<StudioAssetResult> {
  const path = edit.path.replace(/\\/g, "/");
  const problem = sitePathProblem(path);
  if (problem !== undefined) {
    return { version: 1, status: "denied", reason: `The asset path is refused because ${problem}.` };
  }
  const decision = writeDecision(session, path, undefined, undefined);
  if (!decision.allowed || !studioPathAllowed(session, path)) {
    return { version: 1, status: "denied", reason: decision.reason };
  }
  const extension = posix.extname(path).toLowerCase();
  const type = ASSET_TYPES[extension];
  if (type === undefined) {
    return { version: 1, status: "invalid", reason: `The asset type ${extension === "" ? "without an extension" : extension} is not accepted.` };
  }
  if (basename(path).startsWith(".") || /[\u0000-\u001f]/.test(path)) {
    return { version: 1, status: "invalid", reason: "The asset name is hidden or holds a control character." };
  }
  const bytes = typeof edit.content === "string" ? Buffer.from(edit.content, "utf8") : edit.content;
  if (bytes.byteLength === 0) return { version: 1, status: "invalid", reason: "The asset is empty." };
  if (bytes.byteLength > MAX_ASSET_BYTES) {
    return { version: 1, status: "invalid", reason: `The asset is larger than ${MAX_ASSET_BYTES} bytes.` };
  }
  if (!assetBytesMatch(type, bytes)) {
    return { version: 1, status: "invalid", reason: `The bytes do not look like a ${type} file.` };
  }
  const target = join(session.root, path);
  if (!(await assetInsideRoot(session.root, target))) {
    return { version: 1, status: "denied", reason: "The asset destination resolves outside the site root." };
  }
  let exists = false;
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink()) return { version: 1, status: "denied", reason: "The asset destination is a symbolic link." };
    if (!info.isFile()) return { version: 1, status: "denied", reason: "The asset destination is not a regular file." };
    exists = true;
  } catch {
    exists = false;
  }
  if (exists && edit.replace !== true) {
    return { version: 1, status: "denied", reason: "The asset already exists; pass replace: true to overwrite it." };
  }
  const beforeHash = exists ? sha256(await readFile(target)) : "";
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
  const afterHash = sha256(bytes);
  return {
    version: 1,
    status: "saved",
    reason: exists ? "The existing asset was explicitly replaced." : "The validated asset was added.",
    path,
    sha256: afterHash,
    size: bytes.byteLength,
    replaced: exists,
    receipt: receiptOf(session, "add-asset", path, beforeHash, afterHash),
  };
}

/** The output file a page URL writes inside the build folder. */
function previewFile(url: string): string {
  const path = url.replace(/^\/+|\/+$/g, "");
  return path === "" ? "index.html" : `${path}/index.html`;
}

/** Builds one page locally after a valid save, and returns its diff from the session baseline. */
export async function previewStudioPage(session: StudioSession, request: StudioPreviewRequest): Promise<StudioPreviewResult> {
  const loaded = await pageSource(session, request.page);
  if (loaded === undefined) throw new StudioError("studio.unknown-page", `The page ${request.page} is not in the permitted site.`);
  const built = await build({
    root: session.root,
    out: session.out,
    themeRoot: session.themeRoot,
    defaultLayout: session.defaultLayout,
    cache: true,
  });
  const errors = built.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  const diff = unifiedDiff(session.baseline[loaded.source] ?? "", loaded.text, loaded.source);
  if (errors.length > 0) {
    return {
      version: 1,
      status: "failed",
      ...(request.previous === undefined ? {} : { preserved: request.previous }),
      diagnostics: built.diagnostics,
    };
  }
  let html: string;
  try {
    html = await readFile(join(built.out, previewFile(loaded.url)), "utf8");
  } catch {
    return {
      version: 1,
      status: "failed",
      ...(request.previous === undefined ? {} : { preserved: request.previous }),
      diagnostics: [
        {
          id: "studio.preview-missing",
          severity: "error",
          message: `The build did not write ${previewFile(loaded.url)} for ${loaded.source}.`,
        },
        ...built.diagnostics,
      ],
    };
  }
  const preview: StudioPreview = {
    version: 1,
    snapshot: session.snapshot.id,
    page: loaded.url,
    source: loaded.source,
    url: loaded.url,
    html,
    markdown: loaded.text,
    diff,
    diagnostics: built.diagnostics,
    healthy: true,
  };
  return { version: 1, status: "built", preview, diagnostics: built.diagnostics };
}

/** The decision for one read of a page. */
function readDecision(session: StudioSession, source: string, url: string): ReturnType<typeof decideAccess> {
  return decideAccess(session.policy, {
    capability: "read",
    task: session.policy.task,
    snapshot: session.snapshot.id,
    actor: session.identity,
    resource: { kind: "page", id: source, page: url },
  });
}

/** The decision for one save. */
function writeDecision(session: StudioSession, path: string, page: string | undefined, block: string | undefined): ReturnType<typeof decideAccess> {
  return decideAccess(session.policy, {
    capability: "write",
    task: session.policy.task,
    snapshot: session.snapshot.id,
    actor: session.identity,
    approvals: session.approvals,
    operation: "propose-edit",
    path,
    scope: {
      pages: page === undefined ? [] : [page],
      blocks: block === undefined ? [] : [block],
      collections: [],
      files: [path],
    },
  });
}

/** The receipt one successful save produces. */
function receiptOf(session: StudioSession, action: StudioReceipt["action"], path: string, beforeHash: string, afterHash: string): StudioReceipt {
  const base = {
    version: 1 as const,
    session: session.id,
    actor: session.identity.agent,
    action,
    path,
    beforeHash,
    afterHash,
    snapshot: session.snapshot.id,
    policy: accessPolicyFingerprint(session.policy),
  };
  return { ...base, id: sha256(canonicalJson(base)) };
}

/** Refuses a read the policy does not allow; used by the listing and the block read. */
function readAllowed(session: StudioSession, source: string, url: string): boolean {
  return readDecision(session, source, url).allowed;
}

/** Adds the read decision to the listing filter. */
export async function listStudioPageAllowed(session: StudioSession, page: string): Promise<boolean> {
  const found = await studioPage(session, page);
  return found === undefined ? false : readAllowed(session, found.source, found.page.url);
}

/** Proposes publishing the session's files. It never merges, deploys, or writes anything. */
export async function proposeStudioPublish(session: StudioSession, request: StudioPublishRequest = {}): Promise<StudioPublishProposal> {
  const decision = decideAccess(session.policy, {
    capability: "publish",
    task: session.policy.task,
    snapshot: session.snapshot.id,
    actor: session.identity,
    approvals: session.approvals,
    operation: "propose-publish",
  });
  const paths = (request.paths ?? Object.keys(session.snapshot.files))
    .filter((path) => studioPathAllowed(session, path))
    .sort(byCodePoint);
  return {
    version: 1,
    allowed: decision.allowed,
    reason: decision.reason,
    decision,
    paths: decision.allowed ? paths : [],
    snapshot: session.snapshot.id,
  };
}
