/**
 * The local authoring studio (#1874-#1913).
 *
 * A session is local data: it pins a root, an identity, a policy, and the hash of every file the policy permits.
 * Nothing here opens a socket, opens a pull request, merges, or deploys. A caller reads a block by its exact source
 * span, saves through the existing span-preserving patch writer, and builds a local preview.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, posix, relative, resolve, sep } from "node:path";
import { blocksOf } from "../blocks/parse.ts";
import { parseFrontMatter } from "../content/frontmatter.ts";
import { parseMarkdown } from "../markdown/parse.ts";
import { discover, type DiscoveredFile } from "../content/discover.ts";
import { loadConfig } from "../config/load.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { buildModel } from "../model/build.ts";
import { pathMatches } from "../permissions/match.ts";
import type { Page } from "../contracts/index.ts";
import type {
  StudioAsset,
  StudioBlockRef,
  StudioCollection,
  StudioListing,
  StudioPage,
  StudioSession,
  StudioSnapshot,
  StudioStartOptions,
} from "../contracts/authoring-studio.ts";
import { StudioError } from "../contracts/authoring-studio.ts";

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
    if (!studioPathAllowed(session, page.source.file)) continue;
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
