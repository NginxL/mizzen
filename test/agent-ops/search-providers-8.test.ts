// acc-029-search-providers-8: all three adapters apply the same deletion, a network error stays failed, and Pagefind needs no provider
// acc-029-search-providers: the end-to-end acceptance result for external search providers
import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalJson, sha256 } from "../../src/data/lock.ts";
import type { SearchDocument, SearchIndex } from "../../src/outputs/search-index.ts";
import {
  syncSearch,
  type SearchCredentials,
  type ProviderName,
  type SearchTarget,
} from "../../src/outputs/search-sync.ts";
import { withFakeHost, withIndexedSite, withSearchIndex, type FakeRequest } from "../search-runtime.ts";

const SECRET = "e2e-write-1916";
const credentials: SearchCredentials = { get: () => SECRET };
const PROVIDERS: readonly ProviderName[] = ["algolia", "typesense", "meilisearch"];

/** An index over the given documents, with its digest recomputed. */
function indexWith(source: SearchIndex, documents: readonly SearchDocument[]): SearchIndex {
  return { ...source, digest: sha256(canonicalJson(documents)), documents };
}

/** The next build: alpha changed, beta gone, gamma unchanged. */
function nextIndex(index: SearchIndex): SearchIndex {
  const [alpha, , gamma] = index.documents as [SearchDocument, SearchDocument, SearchDocument];
  return indexWith(index, [{ ...alpha, text: "Revised body." }, gamma]);
}

function target(provider: ProviderName, endpoint: string): SearchTarget {
  return {
    provider,
    endpoint,
    index: "docs",
    credential: "WRITE_KEY",
    ...(provider === "algolia" ? { application: "APPID" } : {}),
  };
}

/** The collection field list a compatible Typesense host answers with. */
const TYPESENSE_FIELDS = [
  "id",
  "url",
  "block",
  "lang",
  "version",
  "visibility",
  "title",
  "text",
  "facet_section",
  "facet_collection",
  "facet_status",
  "facet_tags",
].map((name) => ({ name, type: name === "visibility" || name.startsWith("facet_") ? "string[]" : "string" }));

/** Answers one provider's protocol with a small deterministic fake. */
function answerFor(provider: ProviderName, request: FakeRequest): { status?: number; body: string } {
  if (provider === "algolia") {
    return request.path === "/1/indexes/docs/query" ? { body: '{"nbHits":2}' } : { body: '{"taskID":1}' };
  }
  if (provider === "typesense") {
    if (request.path.startsWith("/collections/docs/documents/search")) return { body: '{"found":2}' };
    if (request.method === "GET") return { body: JSON.stringify({ name: "docs", fields: TYPESENSE_FIELDS }) };
    if (request.method === "POST" && request.path.includes("/documents/import")) {
      return { body: '{"success":true}\n' };
    }
    return { body: "{}" };
  }
  if (request.path === "/indexes/docs/search") return { body: '{"estimatedTotalHits":2}' };
  if (request.path.startsWith("/tasks/")) return { body: '{"status":"succeeded"}' };
  return { body: JSON.stringify({ taskUid: 1 }) };
}

/** The request bodies that carry documents, so a test can check what a provider received. */
function writeBodies(provider: ProviderName, requests: readonly FakeRequest[]): string {
  return requests
    .filter((request) => request.method === "DELETE" || request.body.includes("en:posts:"))
    .map((request) => request.body)
    .join("\n");
}

test("all three adapters apply the same update, keep the unchanged page out, and delete the removed page", async () => {
  await withSearchIndex(async (index) => {
    const next = nextIndex(index);
    for (const provider of PROVIDERS) {
      await withFakeHost(
        (request) => answerFor(provider, request),
        async (endpoint, requests) => {
          const receipt = await syncSearch({
            index: next,
            previous: index,
            target: target(provider, endpoint),
            credentials,
          });
          assert.equal(receipt.outcome, "verified", `${provider} verifies the result`);
          assert.deepEqual(receipt.counts, { added: 0, updated: 1, deleted: 1, unchanged: 1 }, `${provider} counts`);
          assert.equal(receipt.digest, next.digest);
          assert.equal(receipt.verification?.matches, 2);

          const bodies = writeBodies(provider, requests);
          assert.match(bodies, /en:posts:alpha/, `${provider} updates the changed page`);
          assert.doesNotMatch(bodies, /en:posts:gamma/, `${provider} leaves the unchanged page alone`);
          assert.ok(
            requests.some(
              (request) => request.method === "DELETE" || request.body.includes('"deleteObject"') || request.body.includes("en:posts:beta"),
            ),
            `${provider} deletes the removed page`,
          );
          assert.equal(requests.map((request) => request.body).join("\n").includes(SECRET), false);
        },
      );
    }
  });
});

test("a simulated network error is a retryable failed receipt, not a success", async () => {
  await withSearchIndex(async (index) => {
    let port = 0;
    await withFakeHost(
      () => ({ body: "{}" }),
      async (endpoint, _requests) => {
        port = Number(new URL(endpoint).port);
      },
    );
    const receipt = await syncSearch({
      index,
      target: target("algolia", `http://127.0.0.1:${port}`),
      credentials,
      wait: async () => {},
    });
    assert.equal(receipt.outcome, "failed");
    assert.equal(receipt.error?.code, "network");
    assert.equal(receipt.error?.retryable, true);
    assert.equal(receipt.attempts, 3, "the retry policy ran out");
  });
});

test("Pagefind builds and answers a query without any configured provider", async () => {
  await withIndexedSite(
    {
      "mizzen.yml": ["title: Offline", "url: https://example.test", ""].join("\n"),
      "guide.md": ["---", "title: Offline guide", "---", "", "Offline searchable body.", ""].join("\n"),
    },
    async (_result, runtime) => {
      const found = await runtime.search("searchable");
      assert.equal(found.results.length, 1);
      assert.equal((await found.results[0]!.data()).url, "/guide/");
    },
  );
});
