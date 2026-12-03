# Search providers

Mizzen writes a static Pagefind index by default, so search works with no service and no network. A consumer that
wants an external search service builds the same content into a provider-neutral index and hands it to an adapter.
The build itself never calls a provider; a sync is an explicit operation with its own credentials and receipt.

## The index manifest

`searchIndex(site)` in `src/outputs/search-index.ts` returns version `1`:

```ts
interface SearchIndex {
  version: 1;
  audience: string[];        // audiences this build serves; empty is public
  digest: string;            // SHA-256 of the documents as canonical JSON
  documents: SearchDocument[];
}

interface SearchDocument {
  id: string;                // stable: `en:posts:release` or `en:guide/install.md`
  url: string;               // output URL, including `base`
  block: string | null;      // first block id when the site locks blocks
  lang: string;              // BCP 47 tag
  version: string | null;    // documentation version folder
  visibility: "public" | "private" | string[];
  title: string;
  text: string;              // body, capped by `search.text` (default 300 characters)
  facets: Record<string, string[]>;
}
```

The input is the site model; the output is a value with no clock, network, or unordered iteration in it, so the same
site gives the same documents, order, and digest. Documents come in URL order. A page with `search: false`, a record
whose own `search` field is `false`, and a site with `search: false` stay out.

`visibleIndex(index, audience)` restricts an index to what an audience may read and recomputes the digest. An empty
audience is the public default, so a restricted document and its title never leave the build for a public destination.

## Adapters

`syncSearch({ index, previous, target })` in `src/outputs/search-sync.ts` performs an explicit sync and returns a
receipt. A target names the write credential by environment variable; the secret is read at sync time and never
written to the config, the index, a receipt, or a log. The transport and credential source are injectable, so a test
uses a fake host and a host can use its own secret store. The build never calls a provider.

```ts
const receipt = await syncSearch({
  index: searchIndex(site),
  previous: lastReceiptIndex, // optional: send only additions, updates, and deletions
  target: {
    provider: "algolia",          // "algolia" | "typesense" | "meilisearch"
    endpoint: "https://example.test",
    application: "APPID",         // Algolia only
    index: "docs",                // index, collection, or Meilisearch uid
    audience: [],                 // empty is public; a restricted document stays out
    credential: "ALGOLIA_WRITE_KEY", // environment variable name
  },
});
```

The same documents and the same stable ids reach every provider:

- **Algolia** receives one batch of `updateObject` and `deleteObject` actions keyed by the index's stable id.
- **Typesense** receives each facet as a filterable string-list field (`facet_<name>`). The adapter reads the
  collection schema first and refuses a missing or differently typed field before writing anything; an absent
  collection is created from the index schema. A rejected import line stays a failed sync.
- **Meilisearch** receives the facets as nested objects and gets `filterable-attributes` set to `visibility`, `lang`,
  `version`, and every `facets.<name>`. The adapter waits for each write's task, polls a task that is still processing,
  and reports a failed, canceled, or unfinished task as a failed sync.

A provider error is a receipt with `outcome: "failed"` and a stable code such as `credential`, `schema`, `response`,
`server`, `network`, `task`, or `verify`; nothing is thrown for a provider problem.

## Incremental sync

`diffIndex(previous, next)` compares two manifests by stable document id into additions, updates, deletions, and
unchanged documents; `syncSearch` accepts `previous` and sends only what changed. A page whose bytes did not move
produces no write, and a page that left the site is deleted by id.

## Credentials and visibility

The target's `credential` is an environment variable name, not a secret; a value with characters an environment name
cannot hold is refused before any request. The secret is read at sync time from the injected credential source (the
process environment by default) and never appears in the config, the index, a receipt, or a provider request body. A
transport error that echoes the secret is redacted in the receipt.

The index is restricted to the target's `audience` before the diff, so a public destination receives no restricted
document and no private title, and only an audience destination receives audience-only content.

## Retries and the receipt

A sync retries a transient failure (`network`, `rate-limit`, `server`) with a bounded policy: three attempts, a
deterministic backoff, and an injectable wait. Every other code stops at once, so a refused credential or a schema
mismatch is not tried again. The write and the verification query retry together, because both are idempotent.

After a successful write the adapter asks the destination a test query (the first document's title, or `query`) and
requires at least one match. The receipt records `outcome` (`verified`, `synced` when no query exists, or `failed`),
the counts, the index digest, `attempts`, and `verification: { query, matches }`. A provider error is a `failed`
receipt with its stable code and `retryable` flag; a query that finds nothing is the `verify` code. No receipt or error
message carries the write credential.

## Offline fallback

`syncSearch` is explicit, so a site with no target and no credentials behaves exactly as before: `mizzen build` writes
`pagefind/`, `search-facets.json`, and the rest of the static index, and search works offline with no service. A
provider sync is never required, and it never runs as part of the build.
