// acc-029-search-providers-3: a Typesense sync validates the collection schema before writing any document
import assert from "node:assert/strict";
import { test } from "node:test";
import { syncSearch, type SearchCredentials, type SearchTarget } from "../../src/outputs/search-sync.ts";
import { withFakeHost, withSearchIndex } from "../search-runtime.ts";

const SECRET = "typesense-write-1908";
const CREDENTIAL = "TYPESENSE_WRITE_KEY";
const credentials: SearchCredentials = { get: (name) => (name === CREDENTIAL ? SECRET : undefined) };

function typesense(endpoint: string): SearchTarget {
  return { provider: "typesense", endpoint, index: "docs", credential: CREDENTIAL };
}

/** The fields a compatible collection answers with, in the shape the sync expects. */
const FIELDS = [
  { name: "id", type: "string" },
  { name: "url", type: "string" },
  { name: "block", type: "string", optional: true },
  { name: "lang", type: "string", facet: true },
  { name: "version", type: "string", optional: true, facet: true },
  { name: "visibility", type: "string[]", facet: true },
  { name: "title", type: "string" },
  { name: "text", type: "string" },
  { name: "facet_section", type: "string[]", facet: true },
  { name: "facet_collection", type: "string[]", facet: true },
  { name: "facet_status", type: "string[]", facet: true },
  { name: "facet_tags", type: "string[]", facet: true },
];

test("a compatible collection receives every document with its facets as string lists", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(
      (request) => {
        if (request.path.startsWith("/collections/docs/documents/search")) return { body: '{"found":3}' };
        if (request.method === "GET") return { body: JSON.stringify({ name: "docs", fields: FIELDS }) };
        return { body: '{"success":true}\n{"success":true}\n{"success":true}\n' };
      },
      async (endpoint, requests) => {
        const receipt = await syncSearch({ index, target: typesense(endpoint), credentials });
        assert.equal(receipt.outcome, "verified");
        assert.deepEqual(receipt.verification, { query: "Alpha", matches: 3 });
        assert.equal(receipt.error, undefined);
        assert.deepEqual(receipt.counts, { added: 3, updated: 0, deleted: 0, unchanged: 0 });

        assert.deepEqual(requests.map((request) => request.method), ["GET", "POST", "GET"]);
        const imported = requests[1]!;
        assert.equal(imported.path, "/collections/docs/documents/import?action=upsert");
        assert.equal(imported.headers["x-typesense-api-key"], SECRET);
        const documents = imported.body.split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
        assert.deepEqual(documents.map((document) => document.id), ["en:posts:alpha", "en:posts:beta", "en:posts:gamma"]);
        assert.deepEqual(documents[0]!.facet_status, ["published"]);
        assert.deepEqual(documents[0]!.facet_tags, ["news", "release"]);
        assert.deepEqual(documents[0]!.visibility, [], "a public document needs no audience");
        assert.equal(imported.body.includes(SECRET), false);
        assert.match(requests[2]!.path, /query_by=title/);
      },
    );
  });
});

test("a schema mismatch is refused before any document is written", async () => {
  await withSearchIndex(async (index) => {
    const mismatched = FIELDS.map((field) => (field.name === "text" ? { ...field, type: "int32" } : field));
    await withFakeHost(
      (request) => {
        if (request.method === "GET") return { body: JSON.stringify({ name: "docs", fields: mismatched }) };
        return { body: '{"success":true}' };
      },
      async (endpoint, requests) => {
        const receipt = await syncSearch({ index, target: typesense(endpoint), credentials });
        assert.equal(receipt.outcome, "failed");
        assert.equal(receipt.error?.code, "schema");
        assert.match(receipt.error?.message ?? "", /text/);
        assert.deepEqual(requests.map((request) => request.method), ["GET"], "nothing is written before the mismatch is known");
      },
    );
  });
});

test("a missing field is refused before any document is written", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(
      (request) => {
        if (request.method === "GET") {
          return { body: JSON.stringify({ name: "docs", fields: FIELDS.filter((field) => field.name !== "facet_tags") }) };
        }
        return { body: '{"success":true}' };
      },
      async (endpoint, requests) => {
        const receipt = await syncSearch({ index, target: typesense(endpoint), credentials });
        assert.equal(receipt.outcome, "failed");
        assert.equal(receipt.error?.code, "schema");
        assert.deepEqual(requests.map((request) => request.method), ["GET"]);
      },
    );
  });
});

test("a missing collection is created from the index schema, then filled", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(
      (request) => {
        if (request.path.startsWith("/collections/docs/documents/search")) return { body: '{"found":3}' };
        if (request.method === "GET") return { status: 404, body: "{}" };
        if (request.path === "/collections") return { body: '{"name":"docs"}' };
        return { body: '{"success":true}\n{"success":true}\n{"success":true}\n' };
      },
      async (endpoint, requests) => {
        const receipt = await syncSearch({ index, target: typesense(endpoint), credentials });
        assert.equal(receipt.outcome, "verified");
        const created = JSON.parse(requests[1]!.body) as { name: string; fields: { name: string; type: string }[] };
        assert.equal(created.name, "docs");
        assert.deepEqual(
          created.fields.filter((field) => field.name.startsWith("facet_")).map((field) => field.name),
          ["facet_collection", "facet_section", "facet_status", "facet_tags"],
        );
        assert.deepEqual(requests.map((request) => request.method), ["GET", "POST", "POST", "GET"]);
      },
    );
  });
});

test("a rejected import line stays a failed sync", async () => {
  await withSearchIndex(async (index) => {
    await withFakeHost(
      (request) => {
        if (request.method === "GET") return { body: JSON.stringify({ name: "docs", fields: FIELDS }) };
        return { body: '{"success":true}\n{"success":false,"error":"bad field"}\n' };
      },
      async (endpoint) => {
        const receipt = await syncSearch({ index, target: typesense(endpoint), credentials });
        assert.equal(receipt.outcome, "failed");
        assert.equal(receipt.error?.code, "response");
      },
    );
  });
});
