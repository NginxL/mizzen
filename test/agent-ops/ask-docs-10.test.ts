// acc-029-ask-docs-10: answer outcomes map onto the existing feedback signal, with the question opt-in only
import assert from "node:assert/strict";
import { test } from "node:test";
import { askDocs, askFeedback } from "../../src/knowledge/ask.ts";
import { askFixture, fakeProvider } from "./ask-docs-fixture.ts";

async function answered() {
  const fixture = await askFixture();
  const { provider } = fakeProvider(() => ({
    status: "answered",
    text: "Run npm install mizzen.",
    citations: [{ page: "install.md", block: "install" }],
  }));
  const result = await askDocs(fixture.index, provider, { query: "install command" });
  return { fixture, result };
}

test("an answer, an unknown, and a correction map to accepted, rejected, and modified", async () => {
  const { fixture, result } = await answered();
  try {
    const accepted = askFeedback(result, { kind: "answer", principal: "reader" });
    assert.equal(accepted.version, 1);
    assert.equal(accepted.signal.outcome, "accepted");
    assert.equal(accepted.signal.taskId, `ask:${result.snapshot}`);
    assert.equal(accepted.signal.evidence, `ask:${result.snapshot}:install.md#install`);
    assert.equal(accepted.signal.principal, "reader");

    const rejected = askFeedback({ ...result, status: "unknown", citations: [] }, { kind: "unknown", principal: "reader" });
    assert.equal(rejected.signal.outcome, "rejected");
    assert.equal(rejected.signal.evidence, `ask:${result.snapshot}`);

    const corrected = askFeedback(result, {
      kind: "correction",
      principal: "reader",
      correction: { field: "answer", value: "Use npm ci.", reason: "The docs say ci." },
    });
    assert.equal(corrected.signal.outcome, "modified");
    assert.deepEqual(corrected.signal.corrections, [
      { field: "answer", value: "Use npm ci.", reason: "The docs say ci." },
    ]);
  } finally {
    fixture.cleanup();
  }
});

test("the raw question is omitted unless the person consents", async () => {
  const { fixture, result } = await answered();
  try {
    const without = askFeedback(result, { kind: "answer", principal: "reader", question: "my private question" });
    assert.equal("question" in without, false);
    assert.equal(JSON.stringify(without).includes("my private question"), false);

    const withConsent = askFeedback(result, {
      kind: "answer",
      principal: "reader",
      question: "my private question",
      consent: true,
    });
    assert.equal(withConsent.question, "my private question");
  } finally {
    fixture.cleanup();
  }
});

test("a correction without its fields is refused", async () => {
  const { fixture, result } = await answered();
  try {
    assert.throws(
      () => askFeedback(result, { kind: "correction", principal: "reader" }),
      /correction needs its field, value, and reason/,
    );
  } finally {
    fixture.cleanup();
  }
});
