/**
 * Explicit provider sync for the provider-neutral search index. A build never calls a provider; a consumer hands a
 * target, a transport, and a credential source to `syncSearch` and reads a receipt. This file exports no output, so the
 * pipeline skips it.
 */
import type { SearchDocument, SearchIndex } from "./search-index.ts";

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
  readonly outcome: "synced" | "failed";
  readonly digest: string;
  readonly counts: {
    readonly added: number;
    readonly updated: number;
    readonly deleted: number;
    readonly unchanged: number;
  };
  readonly attempts: number;
  readonly error?: { readonly code: string; readonly message: string; readonly retryable: boolean };
}

/** What one sync sends: documents to write as upserts and document ids to remove. */
export interface SyncOperations {
  readonly documents: readonly SearchDocument[];
  readonly delete: readonly string[];
}

/** Everything a sync needs. Only the target names a credential, and it names a variable, not a value. */
export interface SearchSyncOptions {
  readonly index: SearchIndex;
  readonly target: SearchTarget;
  readonly credentials?: SearchCredentials;
  readonly transport?: SearchTransport;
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
function baseReceipt(options: SearchSyncOptions, counts: SearchReceipt["counts"]): SearchReceipt {
  return {
    version: 1,
    provider: options.target.provider,
    index: options.target.index,
    audience: options.target.audience ?? [],
    outcome: "synced",
    digest: options.index.digest,
    counts,
    attempts: 1,
  };
}

/** A failed receipt, with the code and a message that never echoes a credential. */
function failed(receipt: SearchReceipt, error: unknown): SearchReceipt {
  const known =
    error instanceof SearchSyncError
      ? error
      : new SearchSyncError("provider", `The search provider failed: ${(error as Error).message}`);
  return {
    ...receipt,
    outcome: "failed",
    error: { code: known.code, message: known.message, retryable: known.retryable },
  };
}

/** The sync work for a fresh index: every document is an add and nothing is deleted. */
export function fullSync(index: SearchIndex): SyncOperations {
  return { documents: index.documents, delete: [] };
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

/** Runs the operations on the target's provider. */
async function execute(
  target: SearchTarget,
  secret: string,
  operations: SyncOperations,
  transport: SearchTransport,
): Promise<void> {
  if (target.provider === "algolia") return algoliaSync(target, secret, operations, transport);
  throw new SearchSyncError("provider", `The ${target.provider} adapter is not implemented yet.`);
}

/**
 * Syncs an index to one provider and returns a receipt. The credential is read from the supplied source at this
 * moment; the target holds only the variable's name, so the secret cannot reach the config, the index, or a receipt.
 * A failure is a receipt with `outcome: "failed"` and a stable code, never a thrown error, so a caller can record it.
 */
export async function syncSearch(options: SearchSyncOptions): Promise<SearchReceipt> {
  const counts = { added: options.index.documents.length, updated: 0, deleted: 0, unchanged: 0 };
  const receipt = baseReceipt(options, counts);
  try {
    const problem = targetProblem(options.target);
    if (problem !== undefined) throw new SearchSyncError("target", problem);
    const credentials = options.credentials ?? environmentCredentials;
    const secret = credentials.get(options.target.credential);
    if (secret === undefined || secret === "") {
      throw new SearchSyncError(
        "credential",
        `No write credential is available in \`${options.target.credential}\`.`,
      );
    }
    await execute(options.target, secret, fullSync(options.index), options.transport ?? fetchTransport);
    return receipt;
  } catch (error) {
    return failed(receipt, error);
  }
}
