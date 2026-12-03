// acc-029-search-providers-7: a sync retries only transient failures, verifies with a test query, and records counts, a digest, and the result without a credential
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SearchSyncError,
  syncSearch,
  type SearchCredentials,
  type SearchTarget,
  type SearchTransport,
} from "../../src/outputs/search-sync.ts";
import { withFakeHost, withSearchIndex, type FakeRequest } from "../search-runtime.ts";

const SECRET = "algolia-write-1912";
const credentials: SearchCredentials = { get: () => SECRET };

function algolia(endpoint: string): SearchTarget {
  return { provider: "algolia", endpoint, application: "APPID", index: "docs", credential: "KEY" };
}

/** A transport over the real test server, so a flaky wrapper sends the same requests it would send for real. */
function overServer(): SearchTransport {
  return async (request) => {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body }),
    });
    return { status: response.status, body: await response.text() };
  };
}

/** Answers a batch write and a verification query. */
function answer(request: FakeRequest): { body: string } {
  return request.path === "/1/indexes/docs/query" ? { body: '{"nbHits":2}' } : { body: '{"taskID":1}' };
}

test("a repeat sync writes nothing and still verifies the index", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(answer, async (endpoint, requests) => {
      const first = await syncSearch({ index, target: algolia(endpoint), credentials });
      assert.equal(first.outcome, "verified");
      assert.deepEqual(first.counts, { added: 3, updated: 0, deleted: 0, unchanged: 0 });
      assert.equal(requests.length, 2);

      const second = await syncSearch({ index, previous: index, target: algolia(endpoint), credentials });
      assert.equal(second.outcome, "verified");
      assert.deepEqual(second.counts, { added: 0, updated: 0, deleted: 0, unchanged: 3 });
      assert.equal(second.digest, index.digest);
      const later = requests.slice(2);
      assert.equal(later.length, 1, "only the verification query runs");
      assert.equal(later[0]!.path, "/1/indexes/docs/query");
    });
  });
});

test("a transient failure is retried with a bounded policy and the receipt records the attempts", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(answer, async (endpoint) => {
      let calls = 0;
      const delays: number[] = [];
      const transport: SearchTransport = async (request) => {
        calls += 1;
        if (calls <= 2) throw new SearchSyncError("network", "temporary network failure", true);
        return overServer()(request);
      };
      const receipt = await syncSearch({
        index,
        target: algolia(endpoint),
        credentials,
        transport,
        wait: async (milliseconds) => {
          delays.push(milliseconds);
        },
      });
      assert.equal(receipt.outcome, "verified");
      assert.equal(receipt.attempts, 3);
      assert.equal(delays.length, 2);
      assert.ok(delays.every((delay) => delay > 0), "a retry waits before the next attempt");
      assert.equal(receipt.verification?.matches, 2);
    });
  });
});

test("an exhausted retry budget stays a retryable failed receipt with its attempts", async () => {
  await withSearchIndex(async (index) => {
    const delays: number[] = [];
    const transport: SearchTransport = async () => {
      throw new SearchSyncError("server", "answer 503", true);
    };
    const receipt = await syncSearch({
      index,
      target: algolia("https://example.test"),
      credentials,
      transport,
      wait: async (milliseconds) => {
        delays.push(milliseconds);
      },
    });
    assert.equal(receipt.outcome, "failed");
    assert.equal(receipt.attempts, 3);
    assert.equal(receipt.error?.code, "server");
    assert.equal(receipt.error?.retryable, true);
    assert.equal(delays.length, 2);
  });
});

test("a non-retryable provider error stops at once", async () => {
  await withSearchIndex(async (index) => {
    let calls = 0;
    const transport: SearchTransport = async () => {
      calls += 1;
      throw new SearchSyncError("response", "refused 401", false);
    };
    const receipt = await syncSearch({ index, target: algolia("https://example.test"), credentials, transport });
    assert.equal(receipt.outcome, "failed");
    assert.equal(receipt.attempts, 1);
    assert.equal(calls, 1);
    assert.equal(receipt.error?.code, "response");
  });
});

test("a test query that finds nothing is a failed verification, not a provider success", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(
      (request) => (request.path === "/1/indexes/docs/query" ? { body: '{"nbHits":0}' } : { body: '{"taskID":1}' }),
      async (endpoint) => {
        const receipt = await syncSearch({ index, target: algolia(endpoint), credentials });
        assert.equal(receipt.outcome, "failed");
        assert.equal(receipt.error?.code, "verify");
        assert.equal(receipt.verification, undefined);
        assert.match(receipt.error?.message ?? "", /Alpha/);
        assert.equal(receipt.error?.message.includes(SECRET), false);
      },
    );
  });
});

test("the receipt records counts, the digest, the query, and no credential", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(answer, async (endpoint) => {
      const receipt = await syncSearch({ index, target: algolia(endpoint), credentials, query: "Alpha" });
      assert.deepEqual(receipt, {
        version: 1,
        provider: "algolia",
        index: "docs",
        audience: [],
        outcome: "verified",
        digest: index.digest,
        counts: { added: 3, updated: 0, deleted: 0, unchanged: 0 },
        attempts: 1,
        verification: { query: "Alpha", matches: 2 },
      });
      assert.equal(JSON.stringify(receipt).includes(SECRET), false);
    });
  });
});
