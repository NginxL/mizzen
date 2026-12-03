// acc-029-ask-docs-9: an offline suite checks known, unknown, locale, and version cases, and fails a wrong citation
import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateAsk, type AskEvalCase } from "../../src/knowledge/ask.ts";
import { askFixture, fakeProvider } from "./ask-docs-fixture.ts";

function suite(cases: readonly AskEvalCase[]): { version: 1; cases: readonly AskEvalCase[] } {
  return { version: 1, cases };
}

test("a deterministic fake provider passes known-answer, unknown, locale, and version cases", async () => {
  const fixture = await askFixture();
  try {
    const { provider } = fakeProvider((request) => {
      if (request.query.includes("نصب")) {
        return { status: "answered", text: "نصب را اجرا کنید.", citations: [{ page: "fa.md", block: "nasb" }] };
      }
      if (request.query.includes("install")) {
        return { status: "answered", text: "Run npm install.", citations: [{ page: "install.md", block: "install" }] };
      }
      return { status: "unknown", text: "", citations: [] };
    });
    const report = await evaluateAsk(fixture.index, provider, suite([
      { id: "known", question: { query: "install command" }, expect: { status: "answered", blocks: ["install.md#install"] } },
      { id: "unknown", question: { query: "quantum pizza" }, expect: { status: "unknown" } },
      { id: "locale", question: { query: "دستور نصب", locale: "fa" }, expect: { status: "answered", blocks: ["fa.md#nasb"] } },
      { id: "version", question: { query: "install command", version: "v1" }, expect: { status: "answered", blocks: ["install.md#install"] } },
    ]));
    assert.equal(report.version, 1);
    assert.equal(report.snapshot, fixture.index.snapshot);
    assert.equal(report.passed, true);
    assert.deepEqual(report.cases.map((entry) => [entry.id, entry.passed, entry.status]), [
      ["known", true, "answered"],
      ["unknown", true, "unknown"],
      ["locale", true, "answered"],
      ["version", true, "answered"],
    ]);
  } finally {
    fixture.cleanup();
  }
});

test("a plausible answer with the wrong block citation fails evaluation", async () => {
  const fixture = await askFixture();
  try {
    const wrong = fixture.index.items.find((item) => item.page === "index.md")!;
    const { provider } = fakeProvider(() => ({
      status: "answered",
      text: "Install the command line with npm.",
      citations: [{ page: wrong.page, block: wrong.block }],
    }));
    const report = await evaluateAsk(fixture.index, provider, suite([
      {
        id: "wrong-block",
        question: { query: "install command" },
        expect: { status: "answered", blocks: ["install.md#install"] },
      },
    ]));
    assert.equal(report.passed, false);
    assert.equal(report.cases[0]!.status, "answered");
    assert.deepEqual(report.cases[0]!.reasons, [
      "missing citation install.md#install",
      `unexpected citation ${wrong.page}#${wrong.block}`,
    ]);
  } finally {
    fixture.cleanup();
  }
});

test("an expected answer that becomes unknown fails with its reason", async () => {
  const fixture = await askFixture();
  try {
    const { provider } = fakeProvider(() => ({ status: "answered", text: "No proof.", citations: [] }));
    const report = await evaluateAsk(fixture.index, provider, suite([
      { id: "lost", question: { query: "install command" }, expect: { status: "answered", blocks: ["install.md#install"] } },
    ]));
    assert.equal(report.passed, false);
    assert.deepEqual(report.cases[0]!.reasons, [
      "expected answered, got unknown (unsupported-answer)",
      "missing citation install.md#install",
    ]);
  } finally {
    fixture.cleanup();
  }
});
