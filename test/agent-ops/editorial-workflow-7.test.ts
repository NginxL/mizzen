// acc-029-editorial-workflow-7: the queue writes JSON and optional HTML with owner, state, counts, and schedule, and never publishes a private comment
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { EditorialEntry } from "../../src/contracts/index.ts";
import { build } from "../../src/pipeline/build.ts";
import { editorialSite, markdownPage, writeEditorialLock } from "./editorial-fixture.ts";

const PRIVATE = "private-review-canary-1921";
const POLICY = [
  "html: true",
  "default:",
  "  owner: docs",
  "  reviewers: [grace]",
  "  required: 1",
  "  roles: [reviewer]",
  "",
].join("\n");

const LOCK: readonly EditorialEntry[] = [
  { page: "a.md", state: "draft", owner: "ada" },
  {
    page: "b.md",
    state: "in-review",
    reviewers: ["grace"],
    comments: [
      { id: "first", author: "linus", body: PRIVATE, block: "claim", resolved: true },
      { id: "second", author: "linus", body: `${PRIVATE}-open`, block: "claim" },
    ],
  },
  { page: "c.md", state: "changes-requested" },
  { page: "d.md", state: "approved", reviewers: ["grace"] },
  { page: "e.md", state: "scheduled", schedule: "2026-06-01" },
];

/** The five pages and the policy, under the test root. */
function fixture(parent: string, policy = POLICY): { site: string; theme: string } {
  return editorialSite(parent, {
    "_data/editorial-policy.yml": policy,
    "a.md": markdownPage("Draft", "A draft."),
    "b.md": markdownPage("Review", "In review."),
    "c.md": markdownPage("Changes", "Needs work."),
    "d.md": markdownPage("Approved", "Approved but unapproved."),
    "e.md": markdownPage("Scheduled", "Scheduled."),
  });
}

test("the queue reports every state and count and keeps the review text out of JSON and HTML", async () => {
  const parent = mkdtempSync(join(tmpdir(), "editorial-queue-"));
  try {
    const { site, theme } = fixture(parent);
    writeEditorialLock(site, LOCK);
    const out = join(parent, "out");
    await build({ root: site, out, themeRoot: theme, defaultLayout: "doc", asOf: "2026-01-01" });

    const text = readFileSync(join(out, "editorial-queue.json"), "utf8");
    const report = JSON.parse(text) as {
      version: number;
      asOf: string;
      preview: boolean;
      counts: { byState: Record<string, number>; expired: number; withheld: number; total: number };
      entries: { source: string; state: string; published: boolean; owner?: string; comments: { open: number; stale: number; resolved: number }; schedule?: string }[];
    };
    assert.equal(report.version, 1);
    assert.equal(report.asOf, "2026-01-01");
    assert.equal(report.preview, false);
    assert.deepEqual(report.counts.byState, { draft: 1, "in-review": 1, "changes-requested": 1, approved: 1, scheduled: 1 });
    assert.equal(report.counts.total, 5);
    assert.equal(report.counts.expired, 0);
    assert.equal(report.counts.withheld, 5);
    assert.deepEqual(report.entries.map((entry) => entry.source), ["a.md", "b.md", "c.md", "d.md", "e.md"]);
    assert.deepEqual(report.entries.map((entry) => entry.published), [false, false, false, false, false]);
    assert.equal(report.entries[0]?.owner, "ada");
    assert.deepEqual(report.entries[1]?.comments, { open: 1, stale: 0, resolved: 1 });
    assert.equal(report.entries[4]?.schedule, "2026-06-01");
    assert.equal(text.includes(PRIVATE), false, "a private comment is not in the JSON queue");

    const html = readFileSync(join(out, "editorial-queue.html"), "utf8");
    assert.match(html, /<title>Editorial queue<\/title>/);
    assert.match(html, /<td>draft<\/td>/);
    assert.match(html, /<td>scheduled<\/td>/);
    assert.match(html, /5 pages/);
    assert.equal(html.includes(PRIVATE), false, "a private comment is not in the HTML queue");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("the queue is JSON only unless the policy asks for HTML", async () => {
  const parent = mkdtempSync(join(tmpdir(), "editorial-queue-html-off-"));
  try {
    const { site, theme } = fixture(parent, ["default:", "  required: 1", ""].join("\n"));
    writeFileSync(join(site, "editorial.lock.json"), JSON.stringify({ version: 1, pages: [{ page: "a.md", state: "draft" }] }));
    const out = join(parent, "out");
    await build({ root: site, out, themeRoot: theme, defaultLayout: "doc", asOf: "2026-01-01" });
    assert.equal(typeof JSON.parse(readFileSync(join(out, "editorial-queue.json"), "utf8")), "object");
    assert.throws(() => readFileSync(join(out, "editorial-queue.html")), /ENOENT/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
