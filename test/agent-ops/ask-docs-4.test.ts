// acc-029-ask-docs-4: a citation is proof only when its page, block, span, and snapshot all resolve
import assert from "node:assert/strict";
import { test } from "node:test";
import { askDocs } from "../../src/knowledge/ask.ts";
import { INSTALL_BLOCK, askFixture, fakeProvider } from "./ask-docs-fixture.ts";

test("a real block citation carries its page, block, span, snapshot, and anchor", async () => {
  const fixture = await askFixture();
  try {
    const { provider } = fakeProvider(() => ({
      status: "answered",
      text: "Install the command line with npm.",
      citations: [{ page: "install.md", block: INSTALL_BLOCK }],
    }));
    const answer = await askDocs(fixture.index, provider, { query: "install command" });
    assert.equal(answer.status, "answered");
    assert.deepEqual(answer.citations, [
      {
        page: "install.md",
        url: "/install/",
        href: "/install/#install",
        block: INSTALL_BLOCK,
        span: "install.md:5:1-5:20",
        snapshot: fixture.index.snapshot,
      },
    ]);
  } finally {
    fixture.cleanup();
  }
});

test("a removed or invented block never counts as proof", async () => {
  const fixture = await askFixture();
  try {
    for (const block of ["removed-block", "install"]) {
      const { provider } = fakeProvider(() => ({
        status: "answered",
        text: "A plausible sentence with no real evidence.",
        citations: block === "install"
          ? [{ page: "wrong-page.md", block }]
          : [{ page: "install.md", block }],
      }));
      const answer = await askDocs(fixture.index, provider, { query: "install command" });
      if (block === "install") {
        assert.equal(answer.status, "unknown", "a real block on a wrong page is not proof");
        assert.equal(answer.reason, "unsupported-answer");
      } else {
        assert.equal(answer.status, "unknown", "an invented block is not proof");
        assert.equal(answer.reason, "unsupported-answer");
      }
      assert.deepEqual(answer.citations, []);
      assert.equal(answer.answer, "", "the unsupported text is discarded, not published");
      assert.equal(answer.evidence, "insufficient");
    }
  } finally {
    fixture.cleanup();
  }
});

test("an answer that cites nothing is unknown even when its prose sounds right", async () => {
  const fixture = await askFixture();
  try {
    const { provider } = fakeProvider(() => ({ status: "answered", text: "Run npm install mizzen.", citations: [] }));
    const answer = await askDocs(fixture.index, provider, { query: "install command" });
    assert.equal(answer.status, "unknown");
    assert.equal(answer.reason, "unsupported-answer");
    assert.deepEqual(answer.citations, []);
  } finally {
    fixture.cleanup();
  }
});

test("repeated citations are published once", async () => {
  const fixture = await askFixture();
  try {
    const { provider } = fakeProvider(() => ({
      status: "answered",
      text: "Install it.",
      citations: [
        { page: "install.md", block: INSTALL_BLOCK },
        { page: "install.md", block: INSTALL_BLOCK },
      ],
    }));
    const answer = await askDocs(fixture.index, provider, { query: "install command" });
    assert.equal(answer.citations.length, 1);
  } finally {
    fixture.cleanup();
  }
});
