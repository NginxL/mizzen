// acc-029-ask-docs-5: insufficient evidence returns an explicit unknown with a next place to check
import assert from "node:assert/strict";
import { test } from "node:test";
import { askDocs } from "../../src/knowledge/ask.ts";
import { askFixture, fakeProvider } from "./ask-docs-fixture.ts";

test("a question with no matching evidence never reaches the provider and invents no citation", async () => {
  const fixture = await askFixture();
  try {
    const { provider, requests } = fakeProvider(() => ({ text: "plausible but unsupported", citations: [] }));
    const answer = await askDocs(fixture.index, provider, { query: "quantum chromodynamics pizza" });
    assert.equal(answer.status, "unknown");
    assert.equal(answer.reason, "no-evidence");
    assert.equal(answer.evidence, "insufficient");
    assert.equal(answer.answer, "");
    assert.deepEqual(answer.citations, []);
    assert.equal(requests.length, 0, "the provider is not called without context");
    assert.ok(answer.suggestions.length > 0, "the reader is told where to check next");
    for (const suggestion of answer.suggestions) {
      assert.match(suggestion.url, /^\//);
      assert.equal(fixture.index.items.some((item) => item.page === suggestion.page), true);
    }
  } finally {
    fixture.cleanup();
  }
});

test("a provider that says unknown is published as unknown, with no citation", async () => {
  const fixture = await askFixture();
  try {
    const { provider } = fakeProvider(() => ({ status: "unknown", text: "", citations: [] }));
    const answer = await askDocs(fixture.index, provider, { query: "install command" });
    assert.equal(answer.status, "unknown");
    assert.equal(answer.reason, "provider-unknown");
    assert.deepEqual(answer.citations, []);
    assert.ok(answer.suggestions.length > 0);
  } finally {
    fixture.cleanup();
  }
});

test("a failed provider call is an explicit unknown, never a guessed answer", async () => {
  const fixture = await askFixture();
  try {
    const created = fakeProvider(() => {
      throw new Error("provider offline");
    });
    const answer = await askDocs(fixture.index, created.provider, { query: "install command" });
    assert.equal(answer.status, "unknown");
    assert.equal(answer.reason, "provider-error");
    assert.equal(answer.answer, "");
    assert.deepEqual(answer.citations, []);
    assert.ok(answer.suggestions.length > 0);
  } finally {
    fixture.cleanup();
  }
});

test("unknown output carries no invented citation in any reason", async () => {
  const fixture = await askFixture();
  try {
    const { provider } = fakeProvider(() => ({ status: "answered", text: "made up", citations: [{ page: "x.md", block: "y" }] }));
    const answer = await askDocs(fixture.index, provider, { query: "install command" });
    assert.equal(answer.status, "unknown");
    assert.deepEqual(answer.citations, []);
    assert.equal(answer.answer, "");
  } finally {
    fixture.cleanup();
  }
});
