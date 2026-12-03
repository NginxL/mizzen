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
import { discover, type DiscoveredFile } from "../content/discover.ts";
import { loadConfig } from "../config/load.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { pathMatches } from "../permissions/match.ts";
import type {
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
