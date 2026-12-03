/**
 * Explicit provider sync for the provider-neutral search index. A build never calls a provider; a consumer hands a
 * target, a transport, and a credential source to `syncSearch` and reads a receipt. This file exports no output, so the
 * pipeline skips it.
 */
import type { SearchDocument, SearchIndex } from "./search-index.ts";
import { visibleIndex } from "./search-index.ts";
import { canonicalJson } from "../data/lock.ts";
import { retryDecision, type DurableRetryPolicy } from "../tasks/durable-retry.ts";

/** The providers this engine adapts. */
export type ProviderName = "algolia" | "typesense" | "meilisearch";

/** A destination and the settings a consumer configured. The secret is named, never stored here. */
export interface SearchTarget {
  readonly provider: ProviderName;
  /** Base URL of the provider, such as `https://example.test`. */
  readonly endpoint: string;
  /** The index, collection, or Meilisearch uid to write. */
  readonly index: string;
  /** Algolia application id, sent beside the write key. Unset for the other providers. */
  readonly application?: string;
  /** The audiences this destination serves; an empty list is public. */
  readonly audience?: readonly string[];
  /** Environment variable that holds the write credential. The secret never enters the config or a receipt. */
  readonly credential: string;
}

/** Where a sync reads its write credential. A host may supply a secret store instead of the environment. */
export interface SearchCredentials {
  get(name: string): string | undefined;
}

/** The process environment, the default credential source. */
export const environmentCredentials: SearchCredentials = { get: (name) => process.env[name] };

/** One HTTP request an adapter makes. */
export interface SearchRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** The provider's answer, with the body still text so an adapter decides what to parse. */
export interface SearchResponse {
  readonly status: number;
  readonly body: string;
}

/** The network boundary, injected so a test can use a fake host and a consumer can use its own client. */
export type SearchTransport = (request: SearchRequest) => Promise<SearchResponse>;

/** The default transport, over `fetch`. A transport failure is a retryable network error. */
export const fetchTransport: SearchTransport = async (request) => {
  try {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body }),
    });
    return { status: response.status, body: await response.text() };
  } catch (error) {
    throw new SearchSyncError("network", `The search provider could not be reached: ${(error as Error).message}`, true);
  }
};

/** A sync failure with a stable code a receipt can name without any secret. */
export class SearchSyncError extends Error {
  /** A stable code such as `credential`, `network`, `rate-limit`, `server`, `response`, or `schema`. */
  readonly code: string;
  /** True when repeating the same idempotent request may succeed. */
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable = false) {
    super(message);
    this.name = "SearchSyncError";
    this.code = code;
    this.retryable = retryable;
  }
}

/** What one sync did, safe to store and show: counts, the index digest, and a code, never a credential. */
export interface SearchReceipt {
  readonly version: 1;
  readonly provider: ProviderName;
  readonly index: string;
  readonly audience: readonly string[];
  /** `verified` when the test query found the index, `synced` when no query was available, `failed` otherwise. */
  readonly outcome: "verified" | "synced" | "failed";
  readonly digest: string;
  readonly counts: {
    readonly added: number;
    readonly updated: number;
    readonly deleted: number;
    readonly unchanged: number;
  };
  /** How many attempts the retry policy allowed before the sync finished. */
  readonly attempts: number;
  /** The test query and how many documents it matched, recorded without any credential. */
  readonly verification?: { readonly query: string; readonly matches: number };
  readonly error?: { readonly code: string; readonly message: string; readonly retryable: boolean };
}

/** What one sync sends: documents to write as upserts and document ids to remove. */
export interface SyncOperations {
  readonly documents: readonly SearchDocument[];
  readonly delete: readonly string[];
}

/** The difference between two manifests, by stable document id. */
export interface SearchDiff {
  /** Documents whose id is new. */
  readonly added: readonly SearchDocument[];
  /** Documents whose id exists with different bytes. */
  readonly updated: readonly SearchDocument[];
  /** Ids the next index no longer holds. */
  readonly deleted: readonly string[];
  /** Documents whose id and bytes are the same. */
  readonly unchanged: readonly SearchDocument[];
}

/** Everything a sync needs. Only the target names a credential, and it names a variable, not a value. */
export interface SearchSyncOptions {
  readonly index: SearchIndex;
  /** The index already at the destination; absent sends every document and deletes nothing. */
  readonly previous?: SearchIndex;
  readonly target: SearchTarget;
  readonly credentials?: SearchCredentials;
  readonly transport?: SearchTransport;
  /** The text the final verification query searches for. Default: the first document's title. */
  readonly query?: string;
  /** The retry policy; absent uses a bounded policy for transient provider failures. */
  readonly retry?: DurableRetryPolicy;
  /** How a retry waits; absent uses a timer, and a test passes a no-op. */
  readonly wait?: (milliseconds: number) => Promise<void>;
}

/** A target that cannot work is refused before anything is sent. */
function targetProblem(target: SearchTarget): string | undefined {
  if (!["algolia", "typesense", "meilisearch"].includes(target.provider)) {
    return `Unknown search provider \`${String(target.provider)}\`.`;
  }
  if (!/^https?:\/\//.test(target.endpoint)) return "The search target needs an http or https endpoint.";
  if (target.index === "") return "The search target needs an index name.";
  if (target.credential === "") return "The search target needs the name of the environment variable that holds its write credential.";
  if (target.provider === "algolia" && (target.application ?? "") === "") {
    return "An Algolia target needs its application id.";
  }
  return undefined;
}

/** The receipt fields shared by success and failure. */
function baseReceipt(
  index: SearchIndex,
  target: SearchTarget,
  counts: SearchReceipt["counts"],
): SearchReceipt {
  return {
    version: 1,
    provider: target.provider,
    index: target.index,
    audience: target.audience ?? [],
    outcome: "synced",
    digest: index.digest,
    counts,
    attempts: 1,
  };
}

/** A failed receipt, with the code and a message whose credential, if any, is replaced. */
function failed(
  receipt: SearchReceipt,
  error: unknown,
  secret: string | undefined,
  attempts: number,
): SearchReceipt {
  const known =
    error instanceof SearchSyncError
      ? error
      : new SearchSyncError("provider", `The search provider failed: ${(error as Error).message}`);
  const message =
    secret === undefined || secret === "" ? known.message : known.message.split(secret).join("[redacted]");
  return {
    ...receipt,
    outcome: "failed",
    attempts,
    error: { code: known.code, message, retryable: known.retryable },
  };
}

/**
 * Diffs two manifests by stable document id. A document that no longer exists is a deletion, one whose bytes changed is
 * an update, a new one is an addition, and an identical one is left alone, so a repeat sync writes nothing.
 */
export function diffIndex(previous: SearchIndex | undefined, next: SearchIndex): SearchDiff {
  if (previous === undefined) {
    return { added: next.documents, updated: [], deleted: [], unchanged: [] };
  }
  const before = new Map(previous.documents.map((document) => [document.id, canonicalJson(document)]));
  const added: SearchDocument[] = [];
  const updated: SearchDocument[] = [];
  const unchanged: SearchDocument[] = [];
  const seen = new Set<string>();
  for (const document of next.documents) {
    seen.add(document.id);
    const old = before.get(document.id);
    if (old === undefined) added.push(document);
    else if (old === canonicalJson(document)) unchanged.push(document);
    else updated.push(document);
  }
  const deleted = previous.documents
    .map((document) => document.id)
    .filter((id) => !seen.has(id));
  return { added, updated, deleted, unchanged };
}

/** The writes a diff needs: new and changed documents as upserts, and removed ids as deletes. */
export function diffOperations(diff: SearchDiff): SyncOperations {
  return { documents: [...diff.added, ...diff.updated], delete: diff.deleted };
}

/** Refuses a non-2xx provider answer with the code its status implies. The body is not echoed, so no secret leaks. */
function checkResponse(provider: ProviderName, response: SearchResponse): void {
  if (response.status >= 200 && response.status < 300) return;
  if (response.status === 429) throw new SearchSyncError("rate-limit", `${provider} rate-limited the sync.`, true);
  if (response.status >= 500) throw new SearchSyncError("server", `${provider} answered ${response.status}.`, true);
  throw new SearchSyncError("response", `${provider} refused the sync with ${response.status}.`);
}

/** Algolia's document form: `objectID` carries the index's stable identity. */
function algoliaDocument(document: SearchDocument): Readonly<Record<string, unknown>> {
  return { objectID: document.id, ...document };
}

/** Writes the operations to one Algolia index in one batch call. */
async function algoliaSync(
  target: SearchTarget,
  secret: string,
  operations: SyncOperations,
  transport: SearchTransport,
): Promise<void> {
  const base = target.endpoint.replace(/\/+$/, "");
  const requests = [
    ...operations.documents.map((document) => ({ action: "updateObject", body: algoliaDocument(document) })),
    ...operations.delete.map((id) => ({ action: "deleteObject", body: { objectID: id } })),
  ];
  if (requests.length === 0) return;
  checkResponse(
    "algolia",
    await transport({
      method: "POST",
      url: `${base}/1/indexes/${encodeURIComponent(target.index)}/batch`,
      headers: {
        "content-type": "application/json",
        "x-algolia-application-id": target.application ?? "",
        "x-algolia-api-key": secret,
      },
      body: JSON.stringify({ requests }),
    }),
  );
}

/** A field name safe in a Typesense schema: lowercase letters, digits, and underscores. */
function typesenseField(name: string): string {
  return `facet_${name.toLowerCase().replace(/[^a-z0-9_]+/g, "_")}`;
}

/** The facet names the index's documents actually use, in code-point order. */
function facetNames(operations: SyncOperations): string[] {
  const names = new Set<string>();
  for (const document of operations.documents) {
    for (const name of Object.keys(document.facets)) names.add(name);
  }
  return [...names].sort();
}

/** The Typesense collection schema the index implies, so a facet stays a filterable string list. */
function typesenseSchema(target: SearchTarget, operations: SyncOperations): Readonly<Record<string, unknown>> {
  return {
    name: target.index,
    fields: [
      { name: "id", type: "string" },
      { name: "url", type: "string" },
      { name: "block", type: "string", optional: true },
      { name: "lang", type: "string", facet: true },
      { name: "version", type: "string", optional: true, facet: true },
      { name: "visibility", type: "string[]", facet: true },
      { name: "title", type: "string" },
      { name: "text", type: "string" },
      ...facetNames(operations).map((name) => ({ name: typesenseField(name), type: "string[]", facet: true })),
    ],
  };
}

/** One document in the Typesense shape: fixed fields plus one string list per facet. */
function typesenseDocument(document: SearchDocument): Readonly<Record<string, unknown>> {
  const mapped: Record<string, unknown> = {
    id: document.id,
    url: document.url,
    lang: document.lang,
    visibility: document.visibility === "public" ? [] : document.visibility === "private" ? ["private"] : document.visibility,
    title: document.title,
    text: document.text,
  };
  if (document.block !== null) mapped.block = document.block;
  if (document.version !== null) mapped.version = document.version;
  for (const [name, values] of Object.entries(document.facets)) mapped[typesenseField(name)] = values;
  return mapped;
}

/** The schema fields a Typesense collection answered with. */
interface TypesenseCollection {
  readonly fields?: readonly { readonly name?: unknown; readonly type?: unknown }[];
}

/**
 * Reads the collection schema and refuses an incompatible one before any write. A missing collection is created with
 * the index's schema, because there is no data to protect yet.
 */
async function typesenseCollection(
  target: SearchTarget,
  secret: string,
  operations: SyncOperations,
  transport: SearchTransport,
): Promise<void> {
  const base = target.endpoint.replace(/\/+$/, "");
  const headers = { "content-type": "application/json", "x-typesense-api-key": secret };
  const url = `${base}/collections/${encodeURIComponent(target.index)}`;
  const existing = await transport({ method: "GET", url, headers });
  if (existing.status === 404) {
    checkResponse(
      "typesense",
      await transport({ method: "POST", url: `${base}/collections`, headers, body: JSON.stringify(typesenseSchema(target, operations)) }),
    );
    return;
  }
  checkResponse("typesense", existing);
  let collection: TypesenseCollection;
  try {
    collection = JSON.parse(existing.body) as TypesenseCollection;
  } catch {
    throw new SearchSyncError("schema", `Typesense returned a collection that is not JSON.`);
  }
  const actual = new Map(
    (collection.fields ?? [])
      .filter((field) => typeof field.name === "string" && typeof field.type === "string")
      .map((field) => [field.name as string, field.type as string]),
  );
  for (const field of typesenseSchema(target, operations).fields as { name: string; type: string }[]) {
    const found = actual.get(field.name);
    if (found === undefined) {
      throw new SearchSyncError(
        "schema",
        `Typesense collection "${target.index}" has no field "${field.name}"; no document was written.`,
      );
    }
    if (found !== field.type) {
      throw new SearchSyncError(
        "schema",
        `Typesense collection "${target.index}" has "${field.name}" as ${found}, not ${field.type}; no document was written.`,
      );
    }
  }
}

/** Writes the operations to one Typesense collection: an upsert import, then one delete per removed id. */
async function typesenseSync(
  target: SearchTarget,
  secret: string,
  operations: SyncOperations,
  transport: SearchTransport,
): Promise<void> {
  const base = target.endpoint.replace(/\/+$/, "");
  const collection = encodeURIComponent(target.index);
  const headers = { "content-type": "text/plain", "x-typesense-api-key": secret };
  await typesenseCollection(target, secret, operations, transport);
  if (operations.documents.length > 0) {
    const body = operations.documents.map((document) => JSON.stringify(typesenseDocument(document))).join("\n");
    const imported = await transport({
      method: "POST",
      url: `${base}/collections/${collection}/documents/import?action=upsert`,
      headers,
      body,
    });
    checkResponse("typesense", imported);
    for (const line of imported.body.split("\n")) {
      if (line.trim() === "") continue;
      let entry: { success?: unknown };
      try {
        entry = JSON.parse(line) as { success?: unknown };
      } catch {
        throw new SearchSyncError("response", "Typesense returned an import result that is not JSON.");
      }
      if (entry.success === false) {
        throw new SearchSyncError("response", `Typesense rejected a document in collection "${target.index}".`);
      }
    }
  }
  for (const id of operations.delete) {
    checkResponse(
      "typesense",
      await transport({
        method: "DELETE",
        url: `${base}/collections/${collection}/documents/${encodeURIComponent(id)}`,
        headers: { "x-typesense-api-key": secret },
      }),
    );
  }
}

/** One document in the Meilisearch shape; `visibility` is always a list so one filter works for every document. */
function meilisearchDocument(document: SearchDocument): Readonly<Record<string, unknown>> {
  return {
    id: document.id,
    url: document.url,
    block: document.block,
    lang: document.lang,
    version: document.version,
    visibility: document.visibility === "public" ? [] : document.visibility === "private" ? ["private"] : document.visibility,
    title: document.title,
    text: document.text,
    facets: document.facets,
  };
}

/** The attributes a query may filter on: the fixed fields and every facet the index writes. */
function meilisearchFilterable(operations: SyncOperations): string[] {
  return [
    "visibility",
    "lang",
    "version",
    ...facetNames(operations).map((name) => `facets.${name}`),
  ];
}

/** How many task polls a sync waits before it reports the task as unfinished. */
const TASK_POLLS = 100;

/**
 * Waits for one Meilisearch task. A failed or canceled task is a failed sync, never a success. The poll limit keeps a
 * provider that never finishes from hanging the caller.
 */
async function meilisearchTask(
  base: string,
  uid: unknown,
  secret: string,
  transport: SearchTransport,
): Promise<void> {
  if (typeof uid !== "number") throw new SearchSyncError("response", "Meilisearch did not return a task id.");
  for (let poll = 0; poll < TASK_POLLS; poll += 1) {
    const response = await transport({
      method: "GET",
      url: `${base}/tasks/${uid}`,
      headers: { authorization: `Bearer ${secret}` },
    });
    checkResponse("meilisearch", response);
    let task: { status?: unknown };
    try {
      task = JSON.parse(response.body) as { status?: unknown };
    } catch {
      throw new SearchSyncError("response", "Meilisearch returned a task that is not JSON.");
    }
    if (task.status === "succeeded") return;
    if (task.status === "failed" || task.status === "canceled") {
      throw new SearchSyncError("task", `Meilisearch task ${uid} ${task.status}.`);
    }
  }
  throw new SearchSyncError("task", `Meilisearch task ${uid} did not finish.`, true);
}

/** Sends one Meilisearch write and waits for the task it returns. */
async function meilisearchWrite(
  base: string,
  secret: string,
  request: SearchRequest,
  transport: SearchTransport,
): Promise<void> {
  const response = await transport(request);
  checkResponse("meilisearch", response);
  let body: { taskUid?: unknown };
  try {
    body = JSON.parse(response.body) as { taskUid?: unknown };
  } catch {
    throw new SearchSyncError("response", "Meilisearch returned a write result that is not JSON.");
  }
  await meilisearchTask(base, body.taskUid, secret, transport);
}

/** Writes the operations to one Meilisearch index and waits for every task. */
async function meilisearchSync(
  target: SearchTarget,
  secret: string,
  operations: SyncOperations,
  transport: SearchTransport,
): Promise<void> {
  const base = target.endpoint.replace(/\/+$/, "");
  const uid = encodeURIComponent(target.index);
  const headers = { "content-type": "application/json", authorization: `Bearer ${secret}` };
  await meilisearchWrite(
    base,
    secret,
    {
      method: "PATCH",
      url: `${base}/indexes/${uid}/settings/filterable-attributes`,
      headers,
      body: JSON.stringify(meilisearchFilterable(operations)),
    },
    transport,
  );
  if (operations.documents.length > 0) {
    await meilisearchWrite(
      base,
      secret,
      {
        method: "POST",
        url: `${base}/indexes/${uid}/documents?primaryKey=id`,
        headers,
        body: JSON.stringify(operations.documents.map(meilisearchDocument)),
      },
      transport,
    );
  }
  for (const id of operations.delete) {
    await meilisearchWrite(
      base,
      secret,
      {
        method: "DELETE",
        url: `${base}/indexes/${uid}/documents/${encodeURIComponent(id)}`,
        headers: { authorization: `Bearer ${secret}` },
      },
      transport,
    );
  }
}

/** Runs the operations on the target's provider. */
async function execute(
  target: SearchTarget,
  secret: string,
  operations: SyncOperations,
  transport: SearchTransport,
): Promise<void> {
  if (target.provider === "algolia") return algoliaSync(target, secret, operations, transport);
  if (target.provider === "typesense") return typesenseSync(target, secret, operations, transport);
  if (target.provider === "meilisearch") return meilisearchSync(target, secret, operations, transport);
  throw new SearchSyncError("provider", `The ${target.provider} adapter is not implemented yet.`);
}

/** The form of a credential reference: an environment variable name, never a secret. */
const CREDENTIAL_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** A bounded retry for transient provider failures: three attempts, a short deterministic backoff. */
const RETRY: DurableRetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 100,
  maxDelayMs: 1_000,
  retryable: ["network", "rate-limit", "server"],
  seed: 1,
};

/** The default delay between attempts. */
const sleep = async (milliseconds: number): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
};

/** A provider's match count, refused when the answer cannot be read. */
function matchCount(provider: ProviderName, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new SearchSyncError("response", `${provider} returned no query result count.`);
  }
  return value;
}

/** Parses a provider's JSON answer, refusing one that is not JSON. */
function jsonOf(provider: ProviderName, response: SearchResponse): unknown {
  try {
    return JSON.parse(response.body) as unknown;
  } catch {
    throw new SearchSyncError("response", `${provider} returned a query result that is not JSON.`);
  }
}

/**
 * Runs the verification query on the destination and returns how many documents matched. The query and the answer are
 * recorded in the receipt; no credential enters either.
 */
async function verifyQuery(
  target: SearchTarget,
  secret: string,
  query: string,
  transport: SearchTransport,
): Promise<number> {
  const base = target.endpoint.replace(/\/+$/, "");
  const index = encodeURIComponent(target.index);
  if (target.provider === "algolia") {
    const response = await transport({
      method: "POST",
      url: `${base}/1/indexes/${index}/query`,
      headers: {
        "content-type": "application/json",
        "x-algolia-application-id": target.application ?? "",
        "x-algolia-api-key": secret,
      },
      body: JSON.stringify({ query, hitsPerPage: 1 }),
    });
    checkResponse("algolia", response);
    const body = jsonOf("algolia", response) as { nbHits?: unknown };
    return matchCount("algolia", body.nbHits);
  }
  if (target.provider === "typesense") {
    const response = await transport({
      method: "GET",
      url: `${base}/collections/${index}/documents/search?q=${encodeURIComponent(query)}&query_by=title&per_page=1`,
      headers: { "x-typesense-api-key": secret },
    });
    checkResponse("typesense", response);
    const body = jsonOf("typesense", response) as { found?: unknown };
    return matchCount("typesense", body.found);
  }
  const response = await transport({
    method: "POST",
    url: `${base}/indexes/${index}/search`,
    headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
    body: JSON.stringify({ q: query, limit: 1 }),
  });
  checkResponse("meilisearch", response);
  const body = jsonOf("meilisearch", response) as { estimatedTotalHits?: unknown; hits?: unknown };
  if (Array.isArray(body.hits) && body.estimatedTotalHits === undefined) return body.hits.length;
  return matchCount("meilisearch", body.estimatedTotalHits);
}

/**
 * Syncs an index to one provider and returns a receipt. The index is first restricted to the target's audience, so a
 * public destination never receives a restricted document or its title. The credential is read from the supplied source
 * at this moment; the target holds only the variable's name, so the secret cannot reach the config, the index, or a
 * receipt. The write and the verification query retry together on a transient failure; both are idempotent. A failure
 * is a receipt with `outcome: "failed"` and a stable code, never a thrown error, so a caller can record it.
 */
export async function syncSearch(options: SearchSyncOptions): Promise<SearchReceipt> {
  const audience = options.target.audience ?? [];
  const index = visibleIndex(options.index, audience);
  const previous = options.previous === undefined ? undefined : visibleIndex(options.previous, audience);
  const diff = diffIndex(previous, index);
  const counts = {
    added: diff.added.length,
    updated: diff.updated.length,
    deleted: diff.deleted.length,
    unchanged: diff.unchanged.length,
  };
  const receipt = baseReceipt(index, options.target, counts);
  const retry = options.retry ?? RETRY;
  const wait = options.wait ?? sleep;
  const query = options.query ?? index.documents[0]?.title;
  let secret: string | undefined;
  let attempts = 1;
  try {
    const problem = targetProblem(options.target);
    if (problem !== undefined) throw new SearchSyncError("target", problem);
    if (!CREDENTIAL_NAME.test(options.target.credential)) {
      throw new SearchSyncError(
        "credential",
        "The target's credential must name an environment variable; the secret itself belongs in the runtime, not the config.",
      );
    }
    const credentials = options.credentials ?? environmentCredentials;
    secret = credentials.get(options.target.credential);
    if (secret === undefined || secret === "") {
      throw new SearchSyncError(
        "credential",
        `No write credential is available in \`${options.target.credential}\`.`,
      );
    }
    const transport = options.transport ?? fetchTransport;
    for (;;) {
      try {
        await execute(options.target, secret, diffOperations(diff), transport);
        if (query === undefined || query === "") return { ...receipt, attempts };
        const matches = await verifyQuery(options.target, secret, query, transport);
        if (matches === 0) {
          throw new SearchSyncError("verify", `The test query "${query}" found no document in "${options.target.index}".`);
        }
        return { ...receipt, attempts, outcome: "verified", verification: { query, matches } };
      } catch (error) {
        const known =
          error instanceof SearchSyncError
            ? error
            : new SearchSyncError("provider", `The search provider failed: ${(error as Error).message}`);
        const decision = retryDecision(retry, known.code, attempts);
        if (!decision.retry) throw known;
        await wait(decision.delayMs);
        attempts += 1;
      }
    }
  } catch (error) {
    return failed(receipt, error, secret, attempts);
  }
}
