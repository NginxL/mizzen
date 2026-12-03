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

Provider adapters, incremental diffs, and sync receipts build on this manifest.
