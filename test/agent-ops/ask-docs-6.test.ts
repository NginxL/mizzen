// acc-029-ask-docs-6: history is bounded and pinned, so another locale or version never leaks into new retrieval
import assert from "node:assert/strict";
import { test } from "node:test";
import { askDocs, type AskHistoryTurn } from "../../src/knowledge/ask.ts";
import { askFixture, fakeProvider } from "./ask-docs-fixture.ts";

function turn(question: string, answer: string, pins: Partial<AskHistoryTurn> = {}): AskHistoryTurn {
  return {
    question,
    answer,
    locale: "en",
    version: "v1",
    snapshot: "snapshot-placeholder",
    ...pins,
  };
}

test("history from another locale, version, or snapshot is dropped before retrieval", async () => {
  const fixture = await askFixture();
  try {
    const { provider, requests } = fakeProvider(() => ({
      status: "answered",
      text: "Install it.",
      citations: [{ page: "install.md", block: "install" }],
    }));
    const answer = await askDocs(fixture.index, provider, {
      query: "install command",
      history: [
        turn("فارسی", "پاسخ", { locale: "fa" }),
        turn("older version", "answer", { version: "v0" }),
        turn("older snapshot", "answer", { snapshot: "other" }),
        turn("older install", "older answer", { snapshot: fixture.index.snapshot }),
      ],
    });
    assert.equal(answer.status, "answered");
    assert.deepEqual(requests[0]!.history, [{ question: "older install", answer: "older answer" }]);
    assert.ok(requests[0]!.context.every((item) => item.page !== "fa.md"), "retrieval stays in the asked locale");
    assert.equal(answer.context.dropped, 3);
  } finally {
    fixture.cleanup();
  }
});

test("a smaller token budget keeps the newest turns and reports what it dropped", async () => {
  const fixture = await askFixture();
  try {
    const { provider, requests } = fakeProvider(() => ({
      status: "answered",
      text: "Install it.",
      citations: [{ page: "install.md", block: "install" }],
    }));
    const history = [
      turn("install one", "answer one", { snapshot: fixture.index.snapshot }),
      turn("install two", "answer two", { snapshot: fixture.index.snapshot }),
      turn("install three", "answer three", { snapshot: fixture.index.snapshot }),
    ];
    const answer = await askDocs(fixture.index, provider, { query: "install command", history, tokenBudget: 13 });
    assert.deepEqual(requests[0]!.history.map((entry) => entry.question), ["install two", "install three"]);
    assert.equal(answer.context.dropped, 1);
    assert.ok(answer.context.tokens <= 13);
    assert.equal(answer.context.tokens, 13);
  } finally {
    fixture.cleanup();
  }
});

test("the same pins keep their history in chronological order", async () => {
  const fixture = await askFixture();
  try {
    const { provider, requests } = fakeProvider(() => ({
      status: "answered",
      text: "Install it.",
      citations: [{ page: "install.md", block: "install" }],
    }));
    const history = [
      turn("first question", "first answer", { snapshot: fixture.index.snapshot }),
      turn("second question", "second answer", { snapshot: fixture.index.snapshot }),
    ];
    const answer = await askDocs(fixture.index, provider, { query: "install command", history });
    assert.deepEqual(requests[0]!.history, [
      { question: "first question", answer: "first answer" },
      { question: "second question", answer: "second answer" },
    ]);
    assert.equal(answer.context.dropped, 0);
  } finally {
    fixture.cleanup();
  }
});
