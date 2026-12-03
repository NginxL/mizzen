// acc-029-search-providers-5: a manifest diff by stable id yields additions, updates, and deletions, so an unchanged page is not written
import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalJson, sha256 } from "../../src/data/lock.ts";
import type { SearchDocument, SearchIndex } from "../../src/outputs/search-index.ts";
import { diffIndex, diffOperations, syncSearch, type SearchCredentials, type SearchTarget } from "../../src/outputs/search-sync.ts";
import { withFakeHost, withSearchIndex } from "../search-runtime.ts";

const SECRET = "algolia-write-1869";
const credentials: SearchCredentials = { get: () => SECRET };

/** An index over the given documents, with its digest recomputed. */
function indexWith(source: SearchIndex, documents: readonly SearchDocument[]): SearchIndex {
  return { ...source, digest: sha256(canonicalJson(documents)), documents };
}

function algolia(endpoint: string): SearchTarget {
  return { provider: "algolia", endpoint, application: "APPID", index: "docs", credential: "KEY" };
}

test("a first sync adds every document and deletes nothing", async () => {
  await withSearchIndex((index) => {
    const diff = diffIndex(undefined, index);
    assert.equal(diff.added.length, 3);
    assert.deepEqual(diff.updated, []);
    assert.deepEqual(diff.deleted, []);
    assert.deepEqual(diff.unchanged, []);
  });
});

test("a repeat sync leaves every unchanged document alone", async () => {
  await withSearchIndex((index) => {
    const diff = diffIndex(index, index);
    assert.deepEqual(diff.added, []);
    assert.deepEqual(diff.updated, []);
    assert.deepEqual(diff.deleted, []);
    assert.equal(diff.unchanged.length, 3);
    assert.deepEqual(diffOperations(diff), { documents: [], delete: [] });
  });
});

test("a removed page is deleted, a changed page is updated, and an unchanged page is not written", async () => {
  await withSearchIndex((index) => {
    const [alpha, beta, gamma] = index.documents as [SearchDocument, SearchDocument, SearchDocument];
    const next = indexWith(
      index,
      [{ ...alpha, title: "Alpha revised" }, gamma],
    );
    const diff = diffIndex(index, next);
    assert.deepEqual(diff.added, []);
    assert.deepEqual(diff.updated.map((document) => document.id), ["en:posts:alpha"]);
    assert.deepEqual(diff.deleted, ["en:posts:beta"]);
    assert.deepEqual(diff.unchanged.map((document) => document.id), ["en:posts:gamma"]);
    assert.deepEqual(diffOperations(diff), { documents: [next.documents[0]!], delete: ["en:posts:beta"] });
    assert.equal(diff.deleted.includes(beta.id), true, "the removed document's id is what a provider deletes");
  });
});

test("a sync sends only the changed and removed documents and reports the counts", async () => {
  await withSearchIndex(async (index) => {
    const [alpha, , gamma] = index.documents as [SearchDocument, SearchDocument, SearchDocument];
    const next = indexWith(index, [{ ...alpha, text: "Revised body." }, gamma]);
    await withFakeHost(
      (request) =>
        request.path === "/1/indexes/docs/query" ? { body: '{"nbHits":2}' } : { body: '{"taskID":1}' },
      async (endpoint, requests) => {
        const receipt = await syncSearch({ index: next, previous: index, target: algolia(endpoint), credentials });
        assert.equal(receipt.outcome, "verified");
        assert.deepEqual(receipt.counts, { added: 0, updated: 1, deleted: 1, unchanged: 1 });

        const batch = JSON.parse(requests[0]!.body) as {
          requests: { action: string; body: Record<string, unknown> }[];
        };
        assert.deepEqual(
          batch.requests.map((entry) => `${entry.action} ${entry.body.objectID}`),
          ["updateObject en:posts:alpha", "deleteObject en:posts:beta"],
          "the unchanged gamma page produces no request",
        );
      },
    );
  });
});

test("a new page is added beside an unchanged one", async () => {
  await withSearchIndex((index) => {
    const alpha = index.documents[0]!;
    const next = indexWith(index, [
      alpha,
      { ...alpha, id: "en:posts:omega", url: "/posts/omega/", title: "Omega" },
    ]);
    const diff = diffIndex(index, next);
    assert.deepEqual(diff.added.map((document) => document.id), ["en:posts:omega"]);
    assert.deepEqual(diff.updated, []);
    assert.deepEqual(diff.deleted, ["en:posts:beta", "en:posts:gamma"]);
    assert.deepEqual(diff.unchanged.map((document) => document.id), ["en:posts:alpha"]);
  });
});
