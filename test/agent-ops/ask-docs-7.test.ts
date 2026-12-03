// acc-029-ask-docs-7: restricted text and metadata never reach an unauthorized provider call, answer, or citation
import assert from "node:assert/strict";
import { test } from "node:test";
import { askDocs } from "../../src/knowledge/ask.ts";
import { INTERNAL_BLOCK, INTERNAL_CANARY, PRIVATE_CANARY, askFixture, fakeProvider } from "./ask-docs-fixture.ts";

const INTERNAL_TITLE = "Internal notes";
const INTERNAL_PAGE = "internal.md";

function citationsInternal(): { status: "answered"; text: string; citations: { page: string; block: string }[] } {
  return {
    status: "answered",
    text: `Only staff should read this: ${INTERNAL_CANARY}`,
    citations: [{ page: INTERNAL_PAGE, block: INTERNAL_BLOCK }],
  };
}

test("an unauthorized reader gets no restricted context, answer, citation, or suggestion", async () => {
  const fixture = await askFixture(["internal"]);
  try {
    assert.ok(fixture.index.items.some((item) => item.page === INTERNAL_PAGE), "the fixture index holds restricted evidence");
    const { provider, requests } = fakeProvider(citationsInternal);
    const answer = await askDocs(fixture.index, provider, {
      query: "install internal notes",
      audience: [],
    });

    assert.equal(answer.status, "unknown");
    assert.equal(answer.reason, "unsupported-answer");
    assert.equal(answer.answer, "");
    assert.deepEqual(answer.citations, []);
    assert.equal(requests.length, 1);
    const sent = JSON.stringify(requests[0]);
    assert.equal(sent.includes(INTERNAL_CANARY), false, "restricted text never reaches the provider");
    assert.equal(sent.includes(INTERNAL_TITLE), false, "restricted metadata never reaches the provider");
    assert.equal(sent.includes(PRIVATE_CANARY), false);
    assert.ok(requests[0]!.context.every((item) => item.page !== INTERNAL_PAGE));

    const published = JSON.stringify(answer);
    assert.equal(published.includes(INTERNAL_CANARY), false);
    assert.equal(published.includes(INTERNAL_TITLE), false);
    assert.equal(published.includes(INTERNAL_PAGE), false, "even the restricted path is not named");
    assert.equal(answer.suggestions.some((suggestion) => suggestion.page === INTERNAL_PAGE), false);
  } finally {
    fixture.cleanup();
  }
});

test("a verified internal reader may use the same restricted evidence", async () => {
  const fixture = await askFixture(["internal"]);
  try {
    const { provider, requests } = fakeProvider(citationsInternal);
    const answer = await askDocs(fixture.index, provider, {
      query: "install internal notes",
      audience: ["internal"],
    });
    assert.equal(answer.status, "answered");
    assert.equal(answer.answer, `Only staff should read this: ${INTERNAL_CANARY}`);
    assert.deepEqual(answer.citations.map((citation) => `${citation.page}#${citation.block}`), [
      `${INTERNAL_PAGE}#${INTERNAL_BLOCK}`,
    ]);
    assert.ok(JSON.stringify(requests[0]!.context).includes(INTERNAL_CANARY));
  } finally {
    fixture.cleanup();
  }
});

test("a private block is readable by no audience, even one that satisfies the page", async () => {
  const fixture = await askFixture(["internal", "staff"]);
  try {
    assert.equal(JSON.stringify(fixture.index.items).includes(PRIVATE_CANARY), false);
    const { provider } = fakeProvider(() => ({ text: PRIVATE_CANARY, citations: [{ page: "install.md", block: "page" }] }));
    const answer = await askDocs(fixture.index, provider, { query: "private block", audience: ["internal", "staff"] });
    assert.equal(answer.citations.length, 0);
    assert.equal(JSON.stringify(answer).includes(PRIVATE_CANARY), false);
  } finally {
    fixture.cleanup();
  }
});
