// acc-029-ask-docs-8: secrets are redacted before the provider, and logging is explicit and question-free
import assert from "node:assert/strict";
import { test } from "node:test";
import { askDocs, redactSecrets, type AskLogEntry } from "../../src/knowledge/ask.ts";
import { askFixture, fakeProvider } from "./ask-docs-fixture.ts";

const KEY = "sk-live-abcdef1234567890";
const TOKEN = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const PASSWORD = "hunter2";

test("a query and history reach the provider with secrets redacted", async () => {
  const fixture = await askFixture();
  try {
    const { provider, requests } = fakeProvider(() => ({
      status: "answered",
      text: "Install it.",
      citations: [{ page: "install.md", block: "install" }],
    }));
    const answer = await askDocs(fixture.index, provider, {
      query: `install with key ${KEY} password=${PASSWORD}`,
      history: [
        {
          question: `token ${TOKEN}`,
          answer: `use password=${PASSWORD}`,
          locale: "en",
          version: "v1",
          snapshot: fixture.index.snapshot,
        },
      ],
    });
    assert.equal(answer.status, "answered");
    const sent = JSON.stringify(requests[0]);
    for (const secret of [KEY, TOKEN, PASSWORD]) assert.equal(sent.includes(secret), false, secret);
    assert.match(requests[0]!.query, /sk-\[redacted\]/);
    assert.match(requests[0]!.query, /password=\[redacted\]/);
    assert.equal(JSON.stringify(answer).includes(KEY), false);
  } finally {
    fixture.cleanup();
  }
});

test("redaction covers common credential shapes and leaves prose alone", () => {
  assert.equal(redactSecrets(`key ${KEY} end`), "key sk-[redacted] end");
  assert.equal(redactSecrets(`token ${TOKEN}`), "token ghp_[redacted]");
  assert.equal(redactSecrets("api_key = abc123"), "api_key = [redacted]");
  assert.equal(redactSecrets("Authorization: Bearer abcdefghijkl"), "Authorization: Bearer [redacted]");
  assert.equal(redactSecrets("Run npm install mizzen."), "Run npm install mizzen.");
});

test("a host log is opt-in and never records the question or its history", async () => {
  const fixture = await askFixture();
  try {
    const entries: AskLogEntry[] = [];
    const { provider } = fakeProvider(() => ({
      status: "answered",
      text: "Install it.",
      citations: [{ page: "install.md", block: "install" }],
    }));

    await askDocs(fixture.index, provider, { query: `install ${KEY}`, history: [] }, { log: (entry) => entries.push(entry) });
    assert.equal(entries.length, 0, "logging is off unless the reader consents");

    await askDocs(fixture.index, provider, { query: `install ${KEY}`, history: [] }, {
      logConsent: true,
      log: (entry) => entries.push(entry),
    });
    assert.equal(entries.length, 1);
    assert.deepEqual(Object.keys(entries[0]!).sort(), ["locale", "reason", "snapshot", "status", "version"]);
    assert.equal(JSON.stringify(entries).includes(KEY), false);
    assert.equal(JSON.stringify(entries).includes("install"), false);
  } finally {
    fixture.cleanup();
  }
});
