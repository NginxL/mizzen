// acc-029-editorial-workflow and acc-029-editorial-workflow-10: the editorial lifecycle runs from draft through requested changes, approval, scheduled publication, and expiry, and blocks self-approval, early publication, and private-comment leaks
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { EditorialEntry } from "../../src/contracts/index.ts";
import { editorialSnapshot, recordApproval, resolveEditorialPolicy, editorialScopeFor, transition } from "../../src/editorial/index.ts";
import { build } from "../../src/pipeline/build.ts";
import { buildModel } from "../../src/model/build.ts";
import { editorialSite, markdownPage, writeEditorialLock } from "./editorial-fixture.ts";

const PRIVATE = "private-comment-canary-1930";
const BODY = "lifecycle-canary-1930";
const BIN = fileURLToPath(new URL("../../bin/mizzen.ts", import.meta.url));

/** Every file under `root`, relative, sorted. */
function filesUnder(root: string, prefix = ""): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...filesUnder(root, path));
    else found.push(path);
  }
  return found.sort();
}

/** Everything a published build wrote, as one string, for a leak check. */
function textOf(root: string): string {
  return filesUnder(root).map((path) => readFileSync(join(root, path), "utf8")).join("\n");
}

test("the full editorial lifecycle publishes only at its day, expires on its day, and never leaks a private comment", async () => {
  const parent = mkdtempSync(join(tmpdir(), "editorial-e2e-"));
  try {
    const { site, theme } = editorialSite(parent, {
      "_data/editorial-policy.yml": [
        "default:",
        "  owner: docs",
        "  reviewers: [grace]",
        "  required: 1",
        "  roles: [reviewer]",
        "",
      ].join("\n"),
      "guide/notice.md": markdownPage(
        "Notice",
        BODY,
        "author: ada\neditorial:\n  expires: 2026-07-01\n  destination: /archive/",
      ),
      "archive.md": markdownPage("Archive", "Older notices live here."),
    });
    const plain = await buildModel(site);
    const page = plain.site.pages.find((candidate) => candidate.source.file === "guide/notice.md");
    assert.ok(page);
    const snapshot = editorialSnapshot(page.markdown);
    const policy = resolveEditorialPolicy({ default: { owner: "docs", reviewers: ["grace"], required: 1, roles: ["reviewer"] } });

    let entry: EditorialEntry = {
      page: "guide/notice.md",
      state: "draft",
      owner: "ada",
      reviewers: ["grace"],
      comments: [{ id: "scope", author: "linus", body: PRIVATE, block: "claim" }],
    };
    const scope = editorialScopeFor(policy, entry.page, entry);
    const context = { ...scope, author: "ada", snapshot };

    const review = transition(entry, { to: "in-review", actor: "ada", at: "2026-05-01", reason: "Ready for review." });
    assert.deepEqual(review.diagnostics, []);
    entry = review.entry;

    const self = recordApproval(entry, context, { actor: "ada", roles: ["reviewer"], at: "2026-05-02", decision: "approved", snapshot });
    assert.equal(self.diagnostics[0]?.id, "editorial.approval-identity");
    assert.match(self.diagnostics[0]?.message ?? "", /(author|owner)/);
    assert.equal(self.entry, entry, "self-approval leaves the state intact");

    const changes = recordApproval(entry, context, { actor: "grace", roles: ["reviewer"], at: "2026-05-02", decision: "changes-requested", reason: "Name the date.", snapshot });
    assert.deepEqual(changes.diagnostics, []);
    entry = changes.entry;
    assert.equal(entry.state, "changes-requested");

    entry = transition(entry, { to: "in-review", actor: "ada", at: "2026-05-03", reason: "Date named." }).entry;
    const approved = recordApproval(entry, context, { actor: "grace", roles: ["reviewer"], at: "2026-05-04", decision: "approved", reason: "Reviewed.", snapshot });
    assert.deepEqual(approved.diagnostics, []);
    assert.equal(approved.entry.state, "approved");
    entry = approved.entry;

    const scheduled = transition(entry, { to: "scheduled", actor: "ada", at: "2026-05-05", schedule: "2026-06-01", snapshot });
    assert.deepEqual(scheduled.diagnostics, []);
    entry = scheduled.entry;
    assert.deepEqual(entry.history?.map(({ from, to }) => `${from}->${to}`), [
      "draft->in-review",
      "in-review->changes-requested",
      "changes-requested->in-review",
      "in-review->approved",
      "approved->scheduled",
    ]);

    writeEditorialLock(site, [entry]);

    const early = join(parent, "out-early");
    await build({ root: site, out: early, themeRoot: theme, defaultLayout: "doc", asOf: "2026-05-31" });
    assert.equal(filesUnder(early).includes("guide/notice/index.html"), false, "early publication is blocked");
    assert.equal(textOf(early).includes(BODY), false);
    assert.equal(textOf(early).includes(PRIVATE), false, "the private comment never reaches a public artifact");
    const earlyQueue = JSON.parse(readFileSync(join(early, "editorial-queue.json"), "utf8")) as { entries: { published: boolean; reason?: string }[] };
    assert.deepEqual(earlyQueue.entries.map(({ published, reason }) => ({ published, reason })), [
      { published: false, reason: "scheduled" },
    ]);

    const published = join(parent, "out-published");
    const command = execFileSync(
      process.execPath,
      [BIN, "build", site, "--out", published, "--theme", theme, "--as-of", "2026-06-01"],
      { encoding: "utf8", cwd: parent },
    );
    assert.equal(command.includes("error"), false, command);
    assert.match(readFileSync(join(published, "guide/notice/index.html"), "utf8"), new RegExp(BODY));
    assert.equal(textOf(published).includes(PRIVATE), false, "the installed command publishes no review text");
    const publishedQueue = readFileSync(join(published, "editorial-queue.json"), "utf8");
    assert.equal(publishedQueue.includes(PRIVATE), false);
    assert.equal(JSON.parse(publishedQueue).entries[0].published, true);

    const expired = join(parent, "out-expired");
    await build({ root: site, out: expired, themeRoot: theme, defaultLayout: "doc", asOf: "2026-07-01" });
    assert.equal(textOf(expired).includes(BODY), false, "the expired body leaves every artifact");
    assert.match(readFileSync(join(expired, "guide/notice/index.html"), "utf8"), /\/archive\//);
    assert.doesNotMatch(readFileSync(join(expired, "sitemap.xml"), "utf8"), /\/guide\/notice\//);
    assert.equal(textOf(expired).includes(PRIVATE), false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
