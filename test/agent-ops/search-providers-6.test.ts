// acc-029-search-providers-6: credentials come from the runtime, and a destination receives only what its audience may read
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { buildModel } from "../../src/model/build.ts";
import type { SearchIndex } from "../../src/outputs/search-index.ts";
import { searchIndex, visibleIndex } from "../../src/outputs/search-index.ts";
import {
  syncSearch,
  type SearchCredentials,
  type SearchTarget,
  type SearchTransport,
} from "../../src/outputs/search-sync.ts";
import { site } from "../data-record-site.ts";
import { withFakeHost } from "../search-runtime.ts";

const SECRET = "staff-write-1901";
const CREDENTIAL = "SEARCH_WRITE_KEY";
const STAFF_TITLE = "Staff handbook-1901";
const STAFF_BODY = "staff-body-1901";
const credentials: SearchCredentials = { get: (name) => (name === CREDENTIAL ? SECRET : undefined) };

const FILES = {
  "mizzen.yml": ["title: Visibility", "url: https://example.test", ""].join("\n"),
  "guide.md": ["---", "title: Public guide", "---", "", "Public body.", ""].join("\n"),
  "handbook.md": ["---", `title: ${STAFF_TITLE}`, "visibility: [staff]", "---", "", STAFF_BODY, ""].join("\n"),
};

/** The staff variant of the fixture, whose index holds a public and a restricted document. */
async function staffIndex(run: (index: SearchIndex) => Promise<void> | void): Promise<void> {
  const root = site(FILES);
  try {
    await run(searchIndex((await buildModel(root, { audience: ["staff"] })).site));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function algolia(endpoint: string, audience: readonly string[] = []): SearchTarget {
  return { provider: "algolia", endpoint, application: "APPID", index: "docs", audience, credential: CREDENTIAL };
}

test("a public destination receives only public documents, with no restricted title in any request", async () => {
  await staffIndex(async (index) => {
    assert.equal(index.documents.length, 2);
    await withFakeHost(
      (request) =>
        request.path === "/1/indexes/docs/query" ? { body: '{"nbHits":1}' } : { body: '{"taskID":1}' },
      async (endpoint, requests) => {
        const receipt = await syncSearch({ index, target: algolia(endpoint), credentials });
        assert.equal(receipt.outcome, "verified");
        assert.deepEqual(receipt.audience, []);
        assert.deepEqual(receipt.counts, { added: 1, updated: 0, deleted: 0, unchanged: 0 });
        assert.equal(receipt.digest, visibleIndex(index, []).digest);

        const body = requests[0]!.body;
        assert.match(body, /Public guide/);
        assert.equal(body.includes(STAFF_TITLE), false, "a restricted title never leaves for a public destination");
        assert.equal(body.includes(STAFF_BODY), false);
        assert.equal(body.includes(SECRET), false);
      },
    );
  });
});

test("an audience destination receives what that audience may read", async () => {
  await staffIndex(async (index) => {
    await withFakeHost(
      (request) =>
        request.path === "/1/indexes/docs/query" ? { body: '{"nbHits":2}' } : { body: '{"taskID":1}' },
      async (endpoint, requests) => {
        const receipt = await syncSearch({ index, target: algolia(endpoint, ["staff"]), credentials });
        assert.equal(receipt.outcome, "verified");
        assert.deepEqual(receipt.audience, ["staff"]);
        assert.deepEqual(receipt.counts, { added: 2, updated: 0, deleted: 0, unchanged: 0 });
        assert.match(requests[0]!.body, /staff-body-1901/);
      },
    );
  });
});

test("a pasted secret in the config is refused as a credential reference before any request", async () => {
  await staffIndex(async (index) => {
    await withFakeHost(
      () => ({ body: "{}" }),
      async (endpoint, requests) => {
        const target = algolia(endpoint);
        const pasted = { ...target, credential: "sk-live-1901-pasted-secret" };
        const receipt = await syncSearch({ index, target: pasted, credentials });
        assert.equal(receipt.outcome, "failed");
        assert.equal(receipt.error?.code, "credential");
        assert.equal(receipt.error?.message.includes("sk-live-1901"), false);
        assert.equal(requests.length, 0);
      },
    );
  });
});

test("a transport error that echoes the secret is redacted in the receipt", async () => {
  await staffIndex(async (index) => {
    const transport: SearchTransport = async () => {
      throw new Error(`the provider refused ${SECRET}`);
    };
    const receipt = await syncSearch({
      index,
      target: algolia("https://example.test"),
      credentials,
      transport,
    });
    assert.equal(receipt.outcome, "failed");
    assert.equal(receipt.error?.message.includes(SECRET), false);
    assert.match(receipt.error?.message ?? "", /\[redacted\]/);
  });
});
