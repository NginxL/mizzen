// acc-029-search-providers-2: an explicit Algolia sync maps the locked index and never stores the write key
import assert from "node:assert/strict";
import { test } from "node:test";
import { syncSearch, type SearchCredentials, type SearchTarget } from "../../src/outputs/search-sync.ts";
import { withFakeHost, withSearchIndex } from "../search-runtime.ts";

const SECRET = "algolia-write-1907";
const CREDENTIAL = "ALGOLIA_WRITE_KEY";

const credentials: SearchCredentials = {
  get: (name) => (name === CREDENTIAL ? SECRET : undefined),
};

function algolia(endpoint: string): SearchTarget {
  return {
    provider: "algolia",
    endpoint,
    application: "APPID",
    index: "docs",
    credential: CREDENTIAL,
  };
}

test("an explicit Algolia sync sends one batch, verifies the result, and keeps every document's identity", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(
      (request) =>
        request.path === "/1/indexes/docs/query" ? { body: '{"nbHits":3}' } : { body: '{"taskID":1}' },
      async (endpoint, requests) => {
        const receipt = await syncSearch({ index, target: algolia(endpoint), credentials });
        assert.equal(receipt.outcome, "verified");
        assert.deepEqual(receipt.counts, { added: 3, updated: 0, deleted: 0, unchanged: 0 });
        assert.equal(receipt.digest, index.digest);
        assert.deepEqual(receipt.verification, { query: "Alpha", matches: 3 });
        assert.equal(receipt.error, undefined);

        assert.equal(requests.length, 2, "one batch request and one verification query");
        const request = requests[0]!;
        assert.equal(request.method, "POST");
        assert.equal(request.path, "/1/indexes/docs/batch");
        assert.equal(request.headers["x-algolia-api-key"], SECRET);
        assert.equal(request.headers["x-algolia-application-id"], "APPID");

        const batch = JSON.parse(request.body) as {
          requests: { action: string; body: Record<string, unknown> }[];
        };
        assert.deepEqual(batch.requests.map((entry) => entry.action), ["updateObject", "updateObject", "updateObject"]);
        assert.deepEqual(
          batch.requests.map((entry) => entry.body.objectID),
          index.documents.map((document) => document.id),
          "the stable index id is the provider's object id",
        );
        assert.deepEqual(batch.requests.map((entry) => entry.body.url), ["/posts/alpha/", "/posts/beta/", "/posts/gamma/"]);
        assert.deepEqual(batch.requests[0]!.body.facets, index.documents[0]!.facets);
        assert.equal(request.body.includes(SECRET), false, "the write key stays in the header, not the document body");
      },
    );
  });
});

test("the credential reference is a variable name, and no receipt or stored target carries the secret", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(
      (request) =>
        request.path === "/1/indexes/docs/query" ? { body: '{"nbHits":3}' } : { body: '{"taskID":1}' },
      async (endpoint) => {
        const target = algolia(endpoint);
        const receipt = await syncSearch({ index, target, credentials });
        assert.equal(JSON.stringify(target).includes(SECRET), false);
        assert.equal(JSON.stringify(receipt).includes(SECRET), false);
        assert.equal(JSON.stringify(index).includes(SECRET), false);
        assert.match(JSON.stringify(receipt), /algolia/);
      },
    );
  });
});

test("a missing credential fails before any request and names only the variable", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(
      () => ({ body: "{}" }),
      async (endpoint, requests) => {
        const receipt = await syncSearch({ index, target: algolia(endpoint), credentials: { get: () => undefined } });
        assert.equal(receipt.outcome, "failed");
        assert.equal(receipt.error?.code, "credential");
        assert.equal(receipt.error?.retryable, false);
        assert.match(receipt.error?.message ?? "", /ALGOLIA_WRITE_KEY/);
        assert.equal(receipt.error?.message.includes(SECRET), false);
        assert.equal(requests.length, 0, "no request is sent without a credential");
      },
    );
  });
});

test("a provider refusal becomes a failed receipt with a stable code", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(
      () => ({ status: 401, body: '{"message":"invalid key"}' }),
      async (endpoint) => {
        const receipt = await syncSearch({ index, target: algolia(endpoint), credentials });
        assert.equal(receipt.outcome, "failed");
        assert.equal(receipt.error?.code, "response");
        assert.equal(receipt.error?.retryable, false);
        assert.equal(receipt.error?.message.includes(SECRET), false);
      },
    );
  });
});
