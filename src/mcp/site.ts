/**
 * The site an MCP server answers about: built once into a temporary folder, rebuilt when a source file changed, and
 * read back through the files the build wrote (`sourcemap.json`, `trust.json`, the Markdown twins) and the site model.
 * Nothing here writes into the site.
 */
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import type { Diagnostic, Page, Site } from "../contracts/index.ts";
import type { AccessPolicy, AccessResource } from "../contracts/permissions.ts";
import { readablePage } from "../permissions/read.ts";
import { readRule } from "../permissions/evaluate.ts";
import { loadConfig } from "../config/load.ts";
import { buildModel } from "../model/build.ts";
import { build } from "../pipeline/build.ts";
import { confine, McpError, toSitePath } from "./limits.ts";

/** One heading of a page, as `sourcemap.json` records it. */
export interface SectionEntry {
  readonly id: string;
  readonly level: number;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly text: string;
}

/** One document page: the model's page and what the build recorded about its source. */
export interface PageInfo {
  readonly page: Page;
  /** Source file, site-relative. */
  readonly source: string;
  readonly template?: string;
  readonly sections: readonly SectionEntry[];
  /** Trust level from `trust.json`, or `unknown`. */
  readonly trust: string;
}

/** Options of {@link SiteState.open}. */
export interface SiteOptions {
  readonly root: string;
  readonly themeRoot: string;
  readonly defaultLayout?: string;
  /** The access policy every tool call is held to; absent means public read only. */
  readonly access?: AccessPolicy;
  /** The explicit as-of date, `YYYY-MM-DD`; it wins over the config's `asOf` and is never read from the clock. */
  readonly asOf?: string;
}

/** Files and folders the fingerprint ignores: hidden ones (`.mizzen`, `.git`) and dependencies. */
const SKIPPED = (name: string): boolean => name.startsWith(".") || name === "node_modules";

function fingerprint(root: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (dir: string): Promise<void> => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      if (SKIPPED(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else {
        const info = await stat(path).catch(() => undefined);
        if (info !== undefined) hash.update(`${relative(root, path).split(sep).join("/")}\0${info.size}\0${info.mtimeMs}\n`);
      }
    }
  };
  return walk(root).then(() => hash.digest("hex"));
}

/** The read surface every tool sees: one finished build, whether it is the live one or a retained one. */
export interface SiteView {
  readonly root: string;
  readonly access: AccessPolicy | undefined;
  readonly out: string;
  readonly site: Site;
  readonly diagnostics: readonly Diagnostic[];
  readonly pages: readonly PageInfo[];
  readonly snapshot: string;
  readonly collections: readonly string[];
  readonly asOf: string | undefined;
  readonly readablePages: readonly PageInfo[];
  readonly privateFolders: readonly string[];
  readable(page: Page): boolean;
  readableCollection(name: string): boolean;
  readableRecord(collection: string, id: string, fields: Readonly<Record<string, unknown>>): boolean;
  readableSource(file: string): boolean;
  find(ref: string): PageInfo | undefined;
  readSource(file: string): Promise<string>;
  readBuilt(file: string): Promise<string>;
  relative(absolute: string): string;
  /** Rebuilds when a source file changed; a retained view never does. */
  refresh?(): Promise<boolean>;
}

/** One retained build: the source copy, the built output, the model, and what a pinned session reads. */
interface Generation {
  readonly source: string;
  readonly out: string;
  readonly site: Site;
  readonly diagnostics: readonly Diagnostic[];
  readonly pages: readonly PageInfo[];
  readonly snapshot: string;
}

// shortcut: a rebuild copies the whole source tree once, and only the last KEPT_SNAPSHOTS builds stay readable;
// upgrade to content-addressed inputs if copying big sites per rebuild becomes expensive.

/** How many finished snapshots stay readable after the live site moves on. */
const KEPT_SNAPSHOTS = 8;

/**
 * A pinned session's view of one finished build. It has the same read surface as {@link SiteState} but reads the
 * retained source copy and output folder, so a repository change never reaches it. It never rebuilds or writes.
 */
class SnapshotView implements SiteView {
  readonly root: string;
  readonly access: AccessPolicy | undefined;
  readonly out: string;
  readonly site: Site;
  readonly diagnostics: readonly Diagnostic[];
  readonly pages: readonly PageInfo[];
  readonly snapshot: string;
  readonly asOf: string | undefined;

  constructor(options: SiteOptions, generation: Generation) {
    this.root = generation.source;
    this.access = options.access;
    this.out = generation.out;
    this.site = generation.site;
    this.diagnostics = generation.diagnostics;
    this.pages = generation.pages;
    this.snapshot = generation.snapshot;
    this.asOf = options.asOf ?? generation.site.config.asOf;
  }

  /** Names of the collections the site declares. */
  get collections(): readonly string[] {
    return Object.keys(this.site.config.collections).sort();
  }

  readable(page: Page): boolean {
    return this.access === undefined || readablePage(this.access, page);
  }

  get readablePages(): readonly PageInfo[] {
    return this.access === undefined ? this.pages : this.pages.filter((info) => readablePage(this.access!, info.page));
  }

  readableCollection(name: string): boolean {
    if (this.access === undefined) return true;
    return readRule(this.access, { kind: "collection", id: name, collection: name }).allowed;
  }

  readableRecord(collection: string, id: string, fields: Readonly<Record<string, unknown>>): boolean {
    if (this.access === undefined) return true;
    const resource: AccessResource = { kind: "record", id, collection };
    if (!readRule(this.access, resource).allowed) return false;
    const allowed = this.access.read.fields?.[collection];
    if (allowed === undefined) return true;
    return Object.keys(fields).every((field) => readRule(this.access!, { kind: "field", id: field, collection, field }).allowed);
  }

  readableSource(file: string): boolean {
    if (this.access === undefined) return true;
    const info = this.pages.find((candidate) => candidate.source === file);
    return info === undefined || readablePage(this.access, info.page);
  }

  find(ref: string): PageInfo | undefined {
    const wanted = ref.replace(/\\/g, "/");
    const withSlash = wanted.endsWith("/") || /\.[a-z0-9]+$/i.test(wanted) ? wanted : `${wanted}/`;
    return this.pages.find((p) => p.page.url === wanted || p.page.url === withSlash || p.source === wanted || p.template === wanted);
  }

  async readSource(file: string): Promise<string> {
    return readFile(await confine(this.root, file), "utf8");
  }

  async readBuilt(file: string): Promise<string> {
    return readFile(await confine(this.out, file), "utf8");
  }

  get privateFolders(): readonly string[] {
    return [this.root, this.out];
  }

  relative(absolute: string): string {
    return toSitePath(this.root, absolute);
  }
}

export class SiteState implements SiteView {
  readonly root: string;
  readonly access: AccessPolicy | undefined;
  readonly #options: SiteOptions;
  #parent = "";
  #seq = 0;
  #print = "";
  #snapshot = "";
  #queue: Promise<unknown> = Promise.resolve();
  /** Finished builds still readable by the sessions pinned to them, oldest first. */
  #generations = new Map<string, Generation>();
  out = "";
  site!: Site;
  diagnostics: readonly Diagnostic[] = [];
  pages: readonly PageInfo[] = [];

  private constructor(options: SiteOptions, root: string) {
    this.#options = options;
    this.root = root;
    this.access = options.access;
  }

  /** Builds the site once and returns its state. */
  static async open(options: SiteOptions): Promise<SiteState> {
    const { realpath } = await import("node:fs/promises");
    const state = new SiteState(options, await realpath(options.root));
    state.#parent = await mkdtemp(join(tmpdir(), "mizzen-mcp-"));
    await state.#rebuild();
    return state;
  }

  /** Names of the collections the site declares. */
  get collections(): readonly string[] {
    return Object.keys(this.site.config.collections).sort();
  }

  /** The content fingerprint every tool of a session is pinned to. */
  get snapshot(): string {
    return this.#snapshot;
  }

  /** The explicit as-of date this site is built with; absent when neither the server nor the config sets one. */
  get asOf(): string | undefined {
    return this.#options.asOf ?? this.site.config.asOf;
  }

  /** The finished build a session pinned to `snapshot` reads, or `undefined` when it is no longer kept. */
  viewOf(snapshot: string): SiteView | undefined {
    if (snapshot === this.#snapshot) return this;
    const generation = this.#generations.get(snapshot);
    return generation === undefined ? undefined : new SnapshotView(this.#options, generation);
  }

  /** Whether the policy allows reading one page; without a policy every page stays visible, as before. */
  readable(page: Page): boolean {
    return this.access === undefined || readablePage(this.access, page);
  }

  /** The page list a tool may read, in the same order. */
  get readablePages(): readonly PageInfo[] {
    return this.access === undefined ? this.pages : this.pages.filter((info) => readablePage(this.access!, info.page));
  }

  /** Whether the policy allows one collection's data; without a policy every collection stays visible. */
  readableCollection(name: string): boolean {
    if (this.access === undefined) return true;
    return readRule(this.access, { kind: "collection", id: name, collection: name }).allowed;
  }

  /** Whether the policy allows one record, by its collection audience and field policy. */
  readableRecord(collection: string, id: string, fields: Readonly<Record<string, unknown>>): boolean {
    if (this.access === undefined) return true;
    const resource: AccessResource = { kind: "record", id, collection };
    if (!readRule(this.access, resource).allowed) return false;
    const allowed = this.access.read.fields?.[collection];
    if (allowed === undefined) return true;
    return Object.keys(fields).every(
      (field) => readRule(this.access!, { kind: "field", id: field, collection, field }).allowed,
    );
  }

  /** The page a source file belongs to, when it is one this policy may read. */
  readableSource(file: string): boolean {
    if (this.access === undefined) return true;
    const info = this.pages.find((candidate) => candidate.source === file);
    return info === undefined || readablePage(this.access, info.page);
  }

  /** Rebuilds when a source file changed since the last build; returns whether it did. Builds never overlap. */
  refresh(force = false): Promise<boolean> {
    const run = this.#queue.then(async () => {
      const print = await fingerprint(this.root);
      if (!force && print === this.#print) return false;
      await this.#rebuild();
      return true;
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #rebuild(): Promise<void> {
    const print = await fingerprint(this.root);
    const snapshot = `snap:${print.slice(0, 32)}`;
    const kept = this.#generations.get(snapshot);
    const source = kept?.source ?? join(this.#parent, `src-${this.#seq}`);
    if (kept === undefined) await cp(this.root, source, { recursive: true, filter: (path) => !SKIPPED(basename(path)) });
    const out = join(this.#parent, `out-${this.#seq++}`);
    const result = await build({
      root: source,
      out,
      themeRoot: this.#options.themeRoot,
      defaultLayout: this.#options.defaultLayout ?? "doc",
      ...(this.#options.asOf === undefined ? {} : { asOf: this.#options.asOf }),
    });
    const model = await buildModel(source, this.#options.asOf === undefined ? {} : { asOf: this.#options.asOf });
    this.out = out;
    this.site = model.site;
    this.diagnostics = result.diagnostics;
    this.#print = print;
    this.#snapshot = snapshot;
    this.pages = await this.#readPages();
    if (kept !== undefined) await rm(kept.out, { recursive: true, force: true });
    this.#generations.set(snapshot, {
      source,
      out,
      site: this.site,
      diagnostics: this.diagnostics,
      pages: this.pages,
      snapshot,
    });
    for (const [old, generation] of this.#generations) {
      if (this.#generations.size <= KEPT_SNAPSHOTS) break;
      this.#generations.delete(old);
      await rm(generation.source, { recursive: true, force: true });
      await rm(generation.out, { recursive: true, force: true });
    }
  }

  async #readPages(): Promise<readonly PageInfo[]> {
    const map = JSON.parse(await readFile(join(this.out, "sourcemap.json"), "utf8")) as {
      pages: { url: string; source: string; template?: string; sections: SectionEntry[] }[];
    };
    const trust = await readFile(join(this.out, "trust.json"), "utf8")
      .then((text) => (JSON.parse(text) as { pages?: Record<string, { level?: string }> }).pages ?? {})
      .catch(() => ({}) as Record<string, { level?: string }>);
    const byUrl = new Map(this.site.pages.map((page) => [page.url, page] as const));
    const pages: PageInfo[] = [];
    for (const entry of map.pages) {
      const page = byUrl.get(entry.url);
      if (page === undefined) continue;
      pages.push({
        page,
        source: entry.source,
        ...(entry.template === undefined ? {} : { template: entry.template }),
        sections: entry.sections,
        trust: trust[entry.url]?.level ?? "unknown",
      });
    }
    return pages;
  }

  /** The page at `url` (with or without a trailing slash) or whose source is `path`. */
  find(ref: string): PageInfo | undefined {
    const wanted = ref.replace(/\\/g, "/");
    const withSlash = wanted.endsWith("/") || /\.[a-z0-9]+$/i.test(wanted) ? wanted : `${wanted}/`;
    return this.pages.find((p) => p.page.url === wanted || p.page.url === withSlash || p.source === wanted || p.template === wanted);
  }

  /** The text of a source file, confined to the site. */
  async readSource(file: string): Promise<string> {
    return readFile(await confine(this.root, file), "utf8");
  }

  /** The text of a file of the built site (a twin, `llms.txt`), confined to the build folder. */
  async readBuilt(file: string): Promise<string> {
    const path = await confine(this.out, file);
    return readFile(path, "utf8");
  }

  /** Folders that must never appear in an answer. */
  get privateFolders(): readonly string[] {
    return [this.root, this.#parent];
  }

  /** A site-relative display path for an absolute one. */
  relative(absolute: string): string {
    return toSitePath(this.root, absolute);
  }

  async close(): Promise<void> {
    await this.#queue.catch(() => undefined);
    await rm(this.#parent, { recursive: true, force: true });
  }
}

/** Throws a tool-readable error when the site has no page for `ref`. */
export function requirePage(site: SiteState, ref: string): PageInfo {
  const found = site.find(ref);
  if (found === undefined) throw new McpError("unknown-page", `No page matches "${ref}".`);
  return found;
}

/** Whether the config of the site at `root` declares collections, without building it. */
export function declaresCollections(root: string): readonly string[] {
  return Object.keys(loadConfig(root).config.collections).sort();
}
