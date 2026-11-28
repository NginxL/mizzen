/**
 * `mizzen data fetch [dir] [--check]`: fetches every `https:` collection source, stores its bytes under
 * `.mizzen/data/`, and writes `mizzen.lock.json`. A build never does this; it only reads what this command pinned.
 *
 * `--check` performs the same reads and compares them with the lock without writing. Exit 0 is all unchanged, 1 is a
 * new, changed, or unreadable source, and 2 is a usage error. The fetcher sends no header that names the site or its
 * owner, bounds the response size, the time, and the redirects, and stores nothing when any source fails.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { loadConfig } from "../config/load.ts";
import { fetchApiSource, isFetchableUrl, type ApiPage } from "../data/api-fetch.ts";
import { loadCollections } from "../data/collections.ts";
import { extractSite } from "../data/extract.ts";
import { dataLimitsOf } from "../data/limits.ts";
import { explain, LINEAGE_FORMAT, type LineageReport } from "../data/lineage.ts";
import { LOCK_FILE, canonicalJson, readLock, sha256, storedPath, writeLock, type DataLock, type LockedExtraction, type LockedSource } from "../data/lock.ts";
import { resolveNpmSource } from "../data/package-source.ts";
import { compileSchemas, schemaSnapshotOf, type CompiledSchemas } from "../data/schema.ts";
import { gitSnapshot, instantOfHttpDate, orderedSnapshot, snapshotOfPinned } from "../data/snapshot.ts";
import type { TransformEvent } from "../data/transform.ts";
import type { CollectionSnapshot } from "../contracts/index.ts";

/** How long one request may take. */
export const FETCH_TIMEOUT_MS = 30_000;

/** How many redirects one request may follow. */
export const FETCH_REDIRECTS = 5;

/** A `fetch` with the one shape this command uses, so a test can point it at a local server. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Options of {@link dataFetch}. */
export interface DataFetchOptions {
  /** The site root: the folder that holds `mizzen.yml`. */
  readonly root: string;
  /** Compare with the lock without writing anything. */
  readonly check?: boolean;
  /** The fetcher; defaults to the runtime's global `fetch`. Tests pass one that talks to a local server. */
  readonly fetch?: FetchLike;
  /**
   * Fetch only these collections. Every other source and snapshot stays in the lock exactly as it was, so two
   * filtered runs update different parts of one lock without dropping each other's work.
   */
  readonly collections?: readonly string[];
}

/** What {@link dataFetch} did, ready for the CLI to print. */
export interface DataFetchResult {
  /** 0 when every source matches, 1 when one is new, changed, or unreadable, 2 for a usage problem. */
  readonly code: number;
  /** One line per source and for the lock file, in config order. */
  readonly messages: readonly string[];
  /** Problems, printed to stderr. */
  readonly errors: readonly string[];
}

/** A source's current bytes and identity. */
interface Current {
  readonly address: string;
  readonly bytes: Uint8Array;
  readonly version?: string;
  readonly packageName?: string;
  /** The response's own date, for a URL. */
  readonly fetchedAt?: string;
}

/** Reads a remote source with a bounded time, size, and redirect count. */
async function fetchRemote(address: string, maxBytes: number, fetcher: FetchLike): Promise<{ readonly bytes: Uint8Array; readonly fetchedAt?: string }> {
  let current = address;
  for (let redirects = 0; redirects <= FETCH_REDIRECTS; redirects++) {
    let url: URL;
    try {
      url = new URL(current);
    } catch {
      throw new Error(`"${current}" is not a URL`);
    }
    if (!isFetchableUrl(url)) throw new Error(`"${current}" is not an https URL`);

    const response = await fetcher(current, {
      redirect: "manual",
      headers: { accept: "*/*" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (location === null) throw new Error(`HTTP ${response.status} from ${current} names no location`);
      if (redirects === FETCH_REDIRECTS) throw new Error(`${address} redirects more than ${FETCH_REDIRECTS} times`);
      current = new URL(location, current).href;
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${current}`);

    const fetchedAt = instantOfHttpDate(response.headers.get("last-modified")) ?? instantOfHttpDate(response.headers.get("date"));
    const withDate = (bytes: Uint8Array) => ({ bytes, ...(fetchedAt === undefined ? {} : { fetchedAt }) });
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`${address} is larger than the ${maxBytes} byte limit`);
    }

    const reader = response.body?.getReader();
    if (reader === undefined) return withDate(new Uint8Array(await response.arrayBuffer()));
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`${address} is larger than the ${maxBytes} byte limit`);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return withDate(bytes);
  }
  throw new Error(`${address} redirects more than ${FETCH_REDIRECTS} times`);
}

/** The source entries a fetched lock holds, sorted by address. */
function sortedSources(entries: ReadonlyMap<string, LockedSource>): Readonly<Record<string, LockedSource>> {
  const sources: Record<string, LockedSource> = {};
  for (const address of [...entries.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    sources[address] = entries.get(address)!;
  }
  return sources;
}

/** True for an address whose bytes `mizzen data fetch` reads over the network. */
function isFetchedAddress(address: string): boolean {
  try {
    return isFetchableUrl(new URL(address));
  } catch {
    return false;
  }
}

/** `snapshot` with the collection's schema, when it compiles, so a later schema can be compared with it. */
function withSchema(snapshot: CollectionSnapshot, schemas: CompiledSchemas, name: string): CollectionSnapshot {
  const schema = schemas.schemas[name];
  return schema === undefined ? snapshot : orderedSnapshot({ ...snapshot, schema: schemaSnapshotOf(schema) });
}

/**
 * Fetches or verifies every remote and package source the config declares. Nothing is written when any source fails,
 * and `check` writes nothing at all.
 */
export async function dataFetch(options: DataFetchOptions): Promise<DataFetchResult> {
  const root = options.root;
  const messages: string[] = [];
  const errors: string[] = [];
  const loaded = loadConfig(root);
  for (const diagnostic of loaded.diagnostics) {
    if (diagnostic.severity === "error") errors.push(diagnostic.message);
  }
  if (errors.length > 0) return { code: 1, messages, errors };

  const config = loaded.config;
  const requested = options.collections;
  if (requested !== undefined) {
    for (const name of requested) {
      if (config.collections[name] === undefined) errors.push(`No collection named "${name}" in mizzen.yml.`);
    }
  }
  if (errors.length > 0) return { code: 2, messages, errors };

  const only = requested !== undefined;
  const compiled = compileSchemas(root, config, {}, []);
  const names = Object.keys(config.collections)
    .filter((name) => requested === undefined || requested.includes(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const pinned = await readLock(root);
  for (const diagnostic of pinned.diagnostics) {
    if (diagnostic.severity === "error") errors.push(diagnostic.message);
  }
  if (errors.length > 0) return { code: 1, messages, errors };

  const fetcher: FetchLike = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const current = new Map<string, Current>();
  // A filtered run starts from the pinned lock, so an unselected source survives the write.
  const next = new Map<string, LockedSource>(only ? Object.entries(pinned.lock.sources) : []);
  const remote = new Map<string, string>();
  const manifests = new Map<string, readonly ApiPage[]>();
  let changed = false;

  /** Reads an installed package file into `current`; false, with the reason in `errors`, when it cannot be pinned. */
  const pinNpm = async (source: string, limits: ReturnType<typeof dataLimitsOf>): Promise<boolean> => {
    const resolved = await resolveNpmSource(root, source);
    if (resolved.source === undefined) {
      errors.push(resolved.diagnostic?.message ?? `Cannot resolve ${source}`);
      return false;
    }
    let bytes: Uint8Array;
    try {
      bytes = await readFile(resolved.source.file);
    } catch {
      errors.push(`Cannot read ${source}`);
      return false;
    }
    if (bytes.byteLength > limits.bytes) {
      errors.push(`${source} is larger than the ${limits.bytes} byte limit`);
      return false;
    }
    current.set(source, { address: source, bytes, version: resolved.source.version, packageName: resolved.source.name });
    return true;
  };

  for (const name of names) {
    const entry = config.collections[name]!;
    const source = entry.source;
    const limits = dataLimitsOf(name, entry);

    // A list of sources pins every package file in it; the collection's snapshot describes the first.
    if (entry.sources !== undefined) {
      for (const one of entry.sources) {
        if (one.startsWith("npm:") && (await pinNpm(one, limits))) {
          if (!remote.has(name)) remote.set(name, one);
        }
      }
      continue;
    }

    if (source.startsWith("npm:")) {
      if (await pinNpm(source, limits)) remote.set(name, source);
    } else if (isFetchedAddress(source)) {
      if (entry.records !== undefined) {
        const fetched = await fetchApiSource({
          collection: name,
          source,
          records: entry.records,
          ...(entry.pagination === undefined ? {} : { pagination: entry.pagination }),
          idField: entry.id ?? "id",
          limits,
          fetcher,
          env: process.env,
        });
        if (fetched.bytes === undefined) {
          errors.push(fetched.diagnostic?.message ?? `Cannot read ${source}`);
          continue;
        }
        current.set(source, {
          address: source,
          bytes: fetched.bytes,
          ...(fetched.fetchedAt === undefined ? {} : { fetchedAt: fetched.fetchedAt }),
        });
        remote.set(name, source);
        if (fetched.pages !== undefined) manifests.set(source, fetched.pages);
      } else {
        try {
          const fetched = await fetchRemote(source, limits.bytes, fetcher);
          current.set(source, { address: source, bytes: fetched.bytes, ...(fetched.fetchedAt === undefined ? {} : { fetchedAt: fetched.fetchedAt }) });
          remote.set(name, source);
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
          continue;
        }
      }
    } else if (/^[a-z][a-z\d+.-]*:/i.test(source)) {
      errors.push(`Collection "${name}" uses "${source}"; only https://, npm:, and site paths are supported.`);
    } else {
      continue;
    }
  }

  if (errors.length > 0) return { code: 1, messages, errors };

  for (const [address, now] of current) {
    const bytes = now.bytes;
    const before = pinned.lock.sources[address];
    const hash = sha256(bytes);
    // An unchanged source keeps the date the lock holds, so fetching it again writes the same bytes.
    const fetchedAt = before !== undefined && before.sha256 === hash ? before.fetchedAt ?? now.fetchedAt : now.fetchedAt;
    const entry: LockedSource = {
      address,
      ...(now.version === undefined ? {} : { version: now.version }),
      bytes: bytes.byteLength,
      sha256: hash,
      ...(fetchedAt === undefined ? {} : { fetchedAt }),
      ...(manifests.get(address) === undefined ? {} : { pages: manifests.get(address)! }),
    };
    next.set(address, entry);
    let same = before !== undefined && canonicalJson(before) === canonicalJson(entry);
    // A matching lock is not enough for a remote source: its stored bytes must still be there and still hash right.
    if (same && before !== undefined && isFetchedAddress(address)) {
      try {
        const stored = await readFile(storedPath(root, before.sha256));
        same = stored.byteLength === before.bytes && sha256(stored) === before.sha256;
      } catch {
        same = false;
      }
    }
    if (before === undefined) {
      changed = true;
      messages.push(`new ${address}`);
    } else if (!same) {
      changed = true;
      messages.push(`changed ${address}`);
    } else {
      messages.push(`unchanged ${address}`);
    }
  }

  // A source the config no longer declares leaves the lock, so the file describes exactly this site. A filtered run
  // never removes anything: it does not read the other collections and cannot say they are gone.
  if (!only) {
    for (const address of Object.keys(pinned.lock.sources)) {
      if (!next.has(address)) {
        changed = true;
        messages.push(`removed ${address}`);
      }
    }
  }

  // Each package or URL collection gets its snapshot from what the lock now holds; a file collection keeps the one
  // `mizzen data snapshot` wrote, and a collection the config no longer declares loses its entry.
  const snapshots: Record<string, CollectionSnapshot> = only ? { ...(pinned.lock.snapshots ?? {}) } : {};
  for (const name of names) {
    const address = remote.get(name);
    const locked = address === undefined ? undefined : next.get(address);
    const now = address === undefined ? undefined : current.get(address);
    if (address !== undefined && locked !== undefined && now !== undefined) {
      snapshots[name] = withSchema(
        snapshotOfPinned({
          address,
          ...(now.packageName === undefined ? {} : { packageName: now.packageName }),
          ...(locked.version === undefined ? {} : { version: locked.version }),
          sha256: locked.sha256,
          ...(locked.fetchedAt === undefined ? {} : { fetchedAt: locked.fetchedAt }),
        }),
        compiled,
        name,
      );
    } else if (!/^(https:\/\/|npm:)/.test(config.collections[name]!.source) && !isFetchedAddress(config.collections[name]!.source) && pinned.lock.snapshots?.[name] !== undefined) {
      snapshots[name] = orderedSnapshot(pinned.lock.snapshots[name]!);
    }
  }
  const sameSnapshots = JSON.stringify(Object.entries(snapshots)) === JSON.stringify(Object.entries(pinned.lock.snapshots ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, orderedSnapshot(v)]));
  if (!sameSnapshots) {
    changed = true;
    messages.push("snapshots updated");
  }

  if (options.check === true) {
    return { code: changed ? 1 : 0, messages, errors };
  }
  if (!changed) return { code: 0, messages, errors };

  for (const [address, now] of current) {
    if (!isFetchedAddress(address)) continue;
    const path = storedPath(root, sha256(now.bytes));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, now.bytes);
  }
  const lock: DataLock = {
    version: 1,
    sources: sortedSources(next),
    ...(Object.keys(snapshots).length > 0 ? { snapshots } : {}),
    ...(pinned.lock.extractions === undefined ? {} : { extractions: pinned.lock.extractions }),
  };
  await writeLock(root, lock);
  messages.push(`wrote ${LOCK_FILE}`);
  return { code: 0, messages, errors };
}


/** Options of {@link dataExtract}. */
export interface DataExtractOptions {
  /** The site root: the folder that holds `mizzen.yml`. */
  readonly root: string;
  /** Compare with the lock without writing anything. */
  readonly check?: boolean;
}

/**
 * `mizzen data extract [dir] [--check]`: reads every local SQLite and NDJSON collection and locks its canonical
 * result. Nothing is written when any collection fails, so a build never reads a partial result.
 */
export async function dataExtract(options: DataExtractOptions): Promise<DataFetchResult> {
  const root = options.root;
  const messages: string[] = [];
  const errors: string[] = [];
  const loaded = loadConfig(root);
  for (const diagnostic of loaded.diagnostics) {
    if (diagnostic.severity === "error") errors.push(diagnostic.message);
  }
  if (errors.length > 0) return { code: 1, messages, errors };

  const pinned = await readLock(root);
  for (const diagnostic of pinned.diagnostics) {
    if (diagnostic.severity === "error") errors.push(diagnostic.message);
  }
  if (errors.length > 0) return { code: 1, messages, errors };

  const result = await extractSite(root, loaded.config);
  for (const diagnostic of result.diagnostics) {
    if (diagnostic.severity === "error") errors.push(diagnostic.message);
  }
  if (errors.length > 0) return { code: 1, messages, errors };

  const next: Record<string, LockedExtraction> = {};
  let changed = false;
  for (const extracted of result.collections) {
    const before = pinned.lock.extractions?.[extracted.name];
    const sameLock = before !== undefined && canonicalJson(before) === canonicalJson(extracted.locked);
    let same = sameLock;
    if (same && before !== undefined) {
      try {
        const stored = await readFile(storedPath(root, before.sha256));
        same = stored.byteLength === before.bytes && sha256(stored) === before.sha256;
      } catch {
        same = false;
      }
    }
    if (before === undefined) {
      changed = true;
      messages.push(`new ${extracted.name} (${extracted.locked.records} records)`);
    } else if (!same) {
      changed = true;
      messages.push(`changed ${extracted.name} (${extracted.locked.records} records)`);
    } else {
      messages.push(`unchanged ${extracted.name}`);
    }
    next[extracted.name] = extracted.locked;
  }
  for (const name of Object.keys(pinned.lock.extractions ?? {})) {
    if (next[name] === undefined) {
      changed = true;
      messages.push(`removed ${name}`);
    }
  }

  if (options.check === true) return { code: changed ? 1 : 0, messages, errors };
  if (!changed) return { code: 0, messages, errors };

  for (const extracted of result.collections) {
    const path = storedPath(root, extracted.locked.sha256);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, extracted.bytes);
  }
  const extractions = Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const lock: DataLock = {
    version: 1,
    sources: pinned.lock.sources,
    ...(pinned.lock.snapshots === undefined ? {} : { snapshots: pinned.lock.snapshots }),
    ...(Object.keys(extractions).length === 0 ? {} : { extractions }),
  };
  await writeLock(root, lock);
  messages.push(`wrote ${LOCK_FILE}`);
  return { code: 0, messages, errors };
}

/** Options of {@link dataSnapshot}. */
export interface DataSnapshotOptions {
  /** The site root: the folder that holds `mizzen.yml`. */
  readonly root: string;
  /** The collection to record. */
  readonly name: string;
  /** Record the last commit even when the file has uncommitted changes. */
  readonly allowDirty?: boolean;
}

/**
 * `mizzen data snapshot <name>`: records the last commit and its date for a file collection in the lock. It reads the
 * local git repository only, refuses a file with uncommitted changes unless `allowDirty` is set, and changes nothing
 * else in the lock.
 */
export async function dataSnapshot(options: DataSnapshotOptions): Promise<DataFetchResult> {
  const { root, name } = options;
  const messages: string[] = [];
  const errors: string[] = [];
  const loaded = loadConfig(root);
  for (const diagnostic of loaded.diagnostics) {
    if (diagnostic.severity === "error") errors.push(diagnostic.message);
  }
  if (errors.length > 0) return { code: 1, messages, errors };

  const entry = loaded.config.collections[name];
  if (entry === undefined) return { code: 2, messages, errors: [`No collection named "${name}" in mizzen.yml.`] };
  if (entry.sources !== undefined) {
    return { code: 2, messages, errors: [`Collection "${name}" reads a list of sources; \`mizzen data fetch\` records the packages, and a snapshot names one file's commit.`] };
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(entry.source)) {
    return { code: 2, messages, errors: [`Collection "${name}" reads "${entry.source}";\`mizzen data fetch\` records it. Only a file in the site has a commit.`] };
  }

  const pinned = await readLock(root);
  for (const diagnostic of pinned.diagnostics) {
    if (diagnostic.severity === "error") errors.push(diagnostic.message);
  }
  if (errors.length > 0) return { code: 1, messages, errors };

  const result = gitSnapshot(root, entry.source, options.allowDirty === true);
  if (!result.ok) return { code: 1, messages, errors: [result.message] };
  const snapshot = withSchema(result.snapshot, compileSchemas(root, loaded.config, {}, []), name);

  const lock: DataLock = { ...pinned.lock, snapshots: { ...pinned.lock.snapshots, [name]: snapshot } };
  await writeLock(root, lock);
  if (result.dirty) messages.push(`warning: ${entry.source} has uncommitted changes; the snapshot names the last commit`);
  messages.push(`snapshot ${name} at ${snapshot.ref} (${snapshot.capturedAt})`);
  messages.push(`wrote ${LOCK_FILE}`);
  return { code: 0, messages, errors };
}

/** Options of {@link dataTransform}. */
export interface DataTransformOptions {
  /** The site root: the folder that holds `mizzen.yml`. */
  readonly root: string;
  /** One collection to preview. Default: every collection that declares transformation rules. */
  readonly name?: string;
  /** Records to show per collection. Default 5. */
  readonly limit?: number;
  /** Print one JSON report instead of text. */
  readonly json?: boolean;
}

/** What {@link dataTransform} read, ready for the CLI to print. */
export interface DataTransformResult {
  /** 0 when no finding is an error, 1 when one is, 2 for a usage problem. */
  readonly code: number;
  /** The sample and the findings. */
  readonly output: string;
  /** Problems, printed to stderr. */
  readonly errors: readonly string[];
}

/** Options of {@link dataExplain}. */
export interface DataExplainOptions {
  /** The site root: the folder that holds `mizzen.yml`. */
  readonly root: string;
  /** The collection to explain. */
  readonly collection: string;
  /** The record id. */
  readonly id: string;
  /** The field path, such as `title` or `author.name`. */
  readonly field: string;
  /** Print the versioned report as JSON. */
  readonly json?: boolean;
  /** Print only permitted metadata: no values, secrets, or internal paths. */
  readonly public?: boolean;
}

/** What {@link dataExplain} found, ready for the CLI to print. */
export interface DataExplainResult {
  /** 0 when the target was found, 1 for a config or load error, 2 for a missing target. */
  readonly code: number;
  /** The readable report or the JSON document. */
  readonly output: string;
  /** Problems, printed to stderr. */
  readonly errors: readonly string[];
}

/** The source an event read, as a person reads it; a public report leaves the internal path out. */
function lineageInputText(event: { readonly input: { readonly collection: string; readonly source?: string; readonly row?: number; readonly page?: number; readonly sha256?: string } }, isPublic: boolean): string {
  const parts = [event.input.collection];
  if (!isPublic && event.input.source !== undefined) parts[0] = `${event.input.collection} ${event.input.source}`;
  if (event.input.row !== undefined) parts.push(`row ${event.input.row}`);
  if (event.input.page !== undefined) parts.push(`page ${event.input.page}`);
  if (event.input.sha256 !== undefined) parts.push(`sha256 ${event.input.sha256.slice(0, 12)}`);
  return parts.join(", ");
}

/** One report as readable lines, without values when it is public. */
function lineageText(report: LineageReport, isPublic: boolean): string {
  const lines = [`lineage ${report.collection}/${report.record} ${report.field} (format ${LINEAGE_FORMAT})`];
  if (!isPublic) lines.push(`value: ${JSON.stringify(report.value)}`);
  if (report.generated) lines.push("generated: yes");
  if (report.snapshot?.ref !== undefined) lines.push(`snapshot: ${report.snapshot.ref}`);
  report.chain.forEach((event, index) => {
    const extra: string[] = [];
    if (event.reason !== undefined) extra.push(event.reason);
    if (event.contributors !== undefined) extra.push(`${event.contributors} input${event.contributors === 1 ? "" : "s"}`);
    if (event.rule !== undefined) extra.push(`rule ${event.rule}`);
    if (event.output !== undefined) extra.push(`${event.output.kind} ${event.output.path}`);
    lines.push(
      `${index + 1}. ${event.stage} ${event.op} ${event.field}${event.from === undefined ? "" : ` <- ${event.from}`} [${lineageInputText(event, isPublic)}]${extra.length === 0 ? "" : ` (${extra.join("; ")})`}`,
    );
  });
  if (report.summarized) lines.push(`summarized: ${report.omitted} earlier stage${report.omitted === 1 ? "" : "s"} omitted`);
  if (report.outputs.length === 0) lines.push("outputs: none");
  return `${lines.join("\n")}\n`;
}

/**
 * Explains one published field: its versioned chain from the raw source to the page and API paths. It loads the site
 * as a build does and writes nothing; a missing collection, record, or field is reported by name.
 */
export async function dataExplain(options: DataExplainOptions): Promise<DataExplainResult> {
  const { config, diagnostics: configDiagnostics } = loadConfig(options.root);
  const configErrors = configDiagnostics.filter((finding) => finding.severity === "error");
  if (configErrors.length > 0) {
    return { code: 1, output: "", errors: configErrors.map(previewLine) };
  }
  if (config.collections[options.collection] === undefined) {
    return { code: 2, output: "", errors: [`the site has no collection "${options.collection}"`] };
  }
  const events: TransformEvent[] = [];
  const loaded = await loadCollections({
    root: options.root,
    config,
    onTransformEvent: (event) => events.push(event),
  });
  const collection = loaded.collections[options.collection];
  if (collection === undefined) {
    const failures = loaded.diagnostics.filter((finding) => finding.severity === "error").map(previewLine);
    return {
      code: 2,
      output: "",
      errors: [`collection "${options.collection}" did not load`, ...failures],
    };
  }
  const pinned = await readLock(options.root);
  const result = await explain(collection, options.id, options.field, {
    root: options.root,
    config,
    collections: loaded.collections,
    transformEvents: events,
    lock: pinned.lock,
    ...(options.public === true ? { public: true } : {}),
  });
  if (!result.ok) return { code: 2, output: "", errors: [result.error] };
  const output = options.json === true
    ? `${JSON.stringify(result.report, null, 2)}\n`
    : lineageText(result.report, options.public === true);
  return { code: 0, output, errors: [] };
}

/** One collection's preview. */
interface TransformPreview {
  readonly name: string;
  readonly steps: number;
  readonly total: number;
  readonly records: readonly { readonly id: string; readonly fields: Readonly<Record<string, unknown>> }[];
}

/** A diagnostic as one line for the preview. */
function previewLine(diagnostic: { readonly severity: string; readonly id: string; readonly message: string; readonly pos?: { readonly file: string; readonly line: number } }): string {
  return `${diagnostic.severity} ${diagnostic.id}: ${diagnostic.message}${diagnostic.pos === undefined ? "" : ` (${diagnostic.pos.file}:${diagnostic.pos.line})`}`;
}

/**
 * Previews the records a collection's transformation rules produce, and every finding they make, without writing
 * anything. It loads the config and the collections exactly as a build does, so the sample and the errors are the
 * ones a build would meet; no cache, lock, or output is written.
 */
export async function dataTransform(options: DataTransformOptions): Promise<DataTransformResult> {
  const limit = options.limit ?? 5;
  const { config, diagnostics: configDiagnostics } = loadConfig(options.root);
  if (options.name !== undefined && config.collections[options.name] === undefined) {
    return { code: 2, output: "", errors: [`the site has no collection "${options.name}"`] };
  }
  const names =
    options.name === undefined
      ? Object.keys(config.collections).filter((name) => config.collections[name]!.transform !== undefined)
      : [options.name];
  const events: TransformEvent[] = [];
  const result = await loadCollections({ root: options.root, config, onTransformEvent: (event) => events.push(event) });
  const previews: TransformPreview[] = names.map((name) => {
    const records = result.collections[name]?.records ?? [];
    return {
      name,
      steps: config.collections[name]!.transform?.steps.length ?? 0,
      total: records.length,
      records: records.slice(0, limit).map((record) => ({ id: record.id, fields: record.fields })),
    };
  });
  const diagnostics = [...configDiagnostics, ...result.diagnostics];
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === "error").map(previewLine);

  if (options.json === true) {
    return {
      code: errors.length === 0 ? 0 : 1,
      output: `${JSON.stringify({ collections: previews, diagnostics, events }, null, 2)}\n`,
      errors,
    };
  }

  const lines: string[] = [];
  if (previews.length === 0) lines.push("no collection declares transformation rules");
  for (const preview of previews) {
    lines.push(`${preview.name}: ${preview.records.length} of ${preview.total} records, ${preview.steps} steps`);
    for (const record of preview.records) lines.push(`- ${record.id}: ${JSON.stringify(record.fields)}`);
  }
  for (const diagnostic of diagnostics) lines.push(previewLine(diagnostic));
  return { code: errors.length === 0 ? 0 : 1, output: `${lines.join("\n")}\n`, errors };
}
