// acc-029-search-providers-4: a Meilisearch sync maps documents and filterable fields into tasks, and a failed task stays failed
import assert from "node:assert/strict";
import { test } from "node:test";
import { syncSearch, type SearchCredentials, type SearchTarget } from "../../src/outputs/search-sync.ts";
import { withFakeHost, withSearchIndex, type FakeRequest } from "../search-runtime.ts";

const SECRET = "meili-write-1909";
const CREDENTIAL = "MEILISEARCH_WRITE_KEY";
const credentials: SearchCredentials = { get: (name) => (name === CREDENTIAL ? SECRET : undefined) };

function meilisearch(endpoint: string): SearchTarget {
  return { provider: "meilisearch", endpoint, index: "docs", credential: CREDENTIAL };
}

/** The task id a fake write answers with, by route. */
function taskOf(request: FakeRequest): number {
  if (request.method === "PATCH") return 1;
  if (request.method === "POST") return 2;
  return 3;
}

test("a sync sets filterable fields, writes every document, and waits for both tasks", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(
      (request) => {
        if (request.path === "/indexes/docs/search") return { body: '{"estimatedTotalHits":3}' };
        if (request.path.startsWith("/tasks/")) return { body: '{"status":"succeeded"}' };
        return { body: JSON.stringify({ taskUid: taskOf(request) }) };
      },
      async (endpoint, requests) => {
        const receipt = await syncSearch({ index, target: meilisearch(endpoint), credentials });
        assert.equal(receipt.outcome, "verified");
        assert.deepEqual(receipt.verification, { query: "Alpha", matches: 3 });
        assert.equal(receipt.error, undefined);

        assert.deepEqual(
          requests.map((request) => `${request.method} ${request.path}`),
          [
            "PATCH /indexes/docs/settings/filterable-attributes",
            "GET /tasks/1",
            "POST /indexes/docs/documents?primaryKey=id",
            "GET /tasks/2",
            "POST /indexes/docs/search",
          ],
        );
        assert.equal(requests[0]!.headers.authorization, `Bearer ${SECRET}`);

        const filterable = JSON.parse(requests[0]!.body) as string[];
        assert.deepEqual(filterable, ["visibility", "lang", "version", "facets.collection", "facets.section", "facets.status", "facets.tags"]);

        const documents = JSON.parse(requests[2]!.body) as Record<string, unknown>[];
        assert.deepEqual(documents.map((document) => document.id), ["en:posts:alpha", "en:posts:beta", "en:posts:gamma"]);
        assert.deepEqual(documents[0]!.visibility, [], "a public document is an empty audience list");
        assert.deepEqual(documents[0]!.facets, index.documents[0]!.facets);
        assert.equal(requests[2]!.body.includes(SECRET), false);
      },
    );
  });
});

test("a processing task is polled until it succeeds", async () => {
  await withSearchIndex(async (index) => {
    let polls = 0;
    await withFakeHost(
      (request) => {
        if (request.path === "/indexes/docs/search") return { body: '{"estimatedTotalHits":3}' };
        if (request.path === "/tasks/1") {
          polls += 1;
          return { body: JSON.stringify({ status: polls === 1 ? "processing" : "succeeded" }) };
        }
        if (request.path.startsWith("/tasks/")) return { body: '{"status":"succeeded"}' };
        return { body: JSON.stringify({ taskUid: taskOf(request) }) };
      },
      async (endpoint, requests) => {
        const receipt = await syncSearch({ index, target: meilisearch(endpoint), credentials });
        assert.equal(receipt.outcome, "verified");
        assert.equal(polls, 2, "the settings task was polled twice");
        assert.equal(requests.filter((request) => request.path === "/tasks/1").length, 2);
      },
    );
  });
});

test("a failed provider task remains a failed sync", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(
      (request) => {
        if (request.path.startsWith("/tasks/")) {
          return { body: '{"status":"failed","error":{"code":"invalid_filterable"}}' };
        }
        return { body: '{"taskUid":1}' };
      },
      async (endpoint, requests) => {
        const receipt = await syncSearch({ index, target: meilisearch(endpoint), credentials });
        assert.equal(receipt.outcome, "failed");
        assert.equal(receipt.error?.code, "task");
        assert.equal(receipt.error?.retryable, false);
        assert.deepEqual(
          requests.map((request) => request.method),
          ["PATCH", "GET"],
          "no document write follows a failed settings task",
        );
      },
    );
  });
});

test("a server error is a retryable failed receipt", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(
      () => ({ status: 503, body: "{}" }),
      async (endpoint) => {
        const receipt = await syncSearch({ index, target: meilisearch(endpoint), credentials });
        assert.equal(receipt.outcome, "failed");
        assert.equal(receipt.error?.code, "server");
        assert.equal(receipt.error?.retryable, true);
      },
    );
  });
});
