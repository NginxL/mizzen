// acc-029-ask-docs-11: every renderer state is expressible, citations are followable, and provider markup is escaped
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AskRenderState } from "../../src/contracts/render.ts";
import { askDocs, askRender } from "../../src/knowledge/ask.ts";
import { askFixture, fakeProvider } from "./ask-docs-fixture.ts";

const STATES: readonly AskRenderState[] = ["loading", "answer", "unknown", "error"];

test("loading and error are complete states before any answer arrives", () => {
  const loading = askRender({ question: "install?", state: "loading" });
  assert.deepEqual(loading, {
    state: "loading",
    question: "install?",
    answerHtml: "",
    citations: [],
    suggestions: [],
    error: null,
  });

  const error = askRender({ question: "install?", state: "error", error: "The answer service is offline." });
  assert.equal(error.state, "error");
  assert.equal(error.error, "The answer service is offline.");
  assert.equal(error.answerHtml, "");
  assert.deepEqual(error.citations, []);
  assert.deepEqual(STATES, ["loading", "answer", "unknown", "error"]);
});

test("an answer state exposes escaped text and actionable citations", async () => {
  const fixture = await askFixture();
  try {
    const { provider } = fakeProvider(() => ({
      status: "answered",
      text: 'Run npm install. <script>alert("pwned")</script>',
      citations: [{ page: "install.md", block: "install" }],
    }));
    const result = await askDocs(fixture.index, provider, { query: "install command" });
    const props = askRender({ question: "install?", state: "answer", result });
    assert.equal(props.state, "answer");
    assert.equal(props.answerHtml.includes("<script>"), false);
    assert.match(props.answerHtml, /&lt;script&gt;/);
    assert.match(props.answerHtml, /&quot;pwned&quot;/);
    assert.deepEqual(props.citations, [
      {
        page: "install.md",
        block: "install",
        span: "install.md:5:1-5:20",
        url: "/install/#install",
        label: "install",
      },
    ]);
    assert.equal(props.error, null);
  } finally {
    fixture.cleanup();
  }
});

test("an unknown state carries suggestions and no answer markup", async () => {
  const fixture = await askFixture();
  try {
    const { provider } = fakeProvider(() => ({ status: "unknown", text: "", citations: [] }));
    const result = await askDocs(fixture.index, provider, { query: "install command" });
    const props = askRender({ question: "install?", state: "unknown", result });
    assert.equal(props.state, "unknown");
    assert.equal(props.answerHtml, "");
    assert.deepEqual(props.citations, []);
    assert.ok(props.suggestions.length > 0);
    assert.equal(props.error, null);
  } finally {
    fixture.cleanup();
  }
});
