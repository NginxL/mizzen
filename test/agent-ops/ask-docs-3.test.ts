// acc-029-ask-docs-3: the public interface validates its input and returns one stable answer shape
import assert from "node:assert/strict";
import { test } from "node:test";
import { askDocs } from "../../src/knowledge/ask.ts";
import { INSTALL_BLOCK, askFixture, fakeProvider } from "./ask-docs-fixture.ts";

const SHAPE = [
  "answer",
  "citations",
  "context",
  "evidence",
  "locale",
  "problems",
  "reason",
  "snapshot",
  "status",
  "suggestions",
  "version",
  "versionLabel",
];

test("an answer always has the same fields and echoes the pins it was asked with", async () => {
  const fixture = await askFixture();
  try {
    const { provider, requests } = fakeProvider(() => ({
      status: "answered",
      text: "Run npm install mizzen.",
      citations: [{ page: "install.md", block: INSTALL_BLOCK }],
    }));
    const answer = await askDocs(fixture.index, provider, {
      query: "How do I install mizzen?",
      locale: "en",
      version: "v1",
      snapshot: fixture.index.snapshot,
    });
    assert.deepEqual(Object.keys(answer).sort(), SHAPE);
    assert.equal(answer.status, "answered");
    assert.equal(answer.evidence, "sufficient");
    assert.equal(answer.reason, null);
    assert.equal(answer.locale, "en");
    assert.equal(answer.versionLabel, "v1");
    assert.equal(answer.snapshot, fixture.index.snapshot);
    assert.equal(answer.citations.length, 1);
    assert.equal(requests.length, 1);
    assert.ok(requests[0]!.context.length > 0, "the provider receives the retrieved blocks");
    assert.equal(requests[0]!.snapshot, fixture.index.snapshot);
  } finally {
    fixture.cleanup();
  }
});

test("an empty query is refused at its field without a provider call", async () => {
  const fixture = await askFixture();
  try {
    const { provider, requests } = fakeProvider(() => ({ text: "unused", citations: [] }));
    const answer = await askDocs(fixture.index, provider, { query: "   " });
    assert.equal(answer.status, "unknown");
    assert.equal(answer.reason, "invalid-input");
    assert.deepEqual(answer.problems.map(({ path, code }) => ({ path, code })), [
      { path: "/query", code: "ask.empty" },
    ]);
    assert.equal(requests.length, 0);
    assert.deepEqual(Object.keys(answer).sort(), SHAPE);
  } finally {
    fixture.cleanup();
  }
});

test("a question for another snapshot or version is refused before retrieval", async () => {
  const fixture = await askFixture();
  try {
    const { provider, requests } = fakeProvider(() => ({ text: "unused", citations: [] }));
    const wrongSnapshot = await askDocs(fixture.index, provider, { query: "install", snapshot: "other" });
    assert.equal(wrongSnapshot.status, "unknown");
    assert.equal(wrongSnapshot.reason, "snapshot-mismatch");
    const wrongVersion = await askDocs(fixture.index, provider, { query: "install", version: "v2" });
    assert.equal(wrongVersion.status, "unknown");
    assert.equal(wrongVersion.reason, "version-mismatch");
    assert.equal(requests.length, 0);
  } finally {
    fixture.cleanup();
  }
});

test("the requested locale selects the localized evidence", async () => {
  const fixture = await askFixture();
  try {
    const { provider, requests } = fakeProvider(() => ({
      status: "answered",
      text: "دستور نصب را اجرا کنید.",
      citations: [{ page: "fa.md", block: "nasb" }],
    }));
    const answer = await askDocs(fixture.index, provider, { query: "دستور نصب", locale: "fa" });
    assert.equal(answer.status, "answered");
    assert.equal(answer.locale, "fa");
    assert.equal(answer.citations[0]!.page, "fa.md");
    assert.ok(requests[0]!.context.every((item) => item.page === "fa.md"));
  } finally {
    fixture.cleanup();
  }
});
