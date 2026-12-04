// acc-029-editorial-workflow-5: the schedule is read from front matter or the lock, and an explicit as-of date publishes only approved content at or after its time
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { editorialSnapshot } from "../../src/editorial/index.ts";
import { buildModel } from "../../src/model/build.ts";
import { build } from "../../src/pipeline/build.ts";
import { editorialSite, markdownPage, writeEditorialLock } from "./editorial-fixture.ts";

const POLICY = [
  "default:",
  "  owner: docs",
  "  reviewers: [grace]",
  "  required: 1",
  "  roles: [reviewer]",
  "",
].join("\n");

const PAGES = {
  "_data/editorial-policy.yml": POLICY,
  "guide/install.md": markdownPage("Install", "Install the package."),
  "blog/post.md": markdownPage("Post", "The release is out.", "editorial:\n  schedule: 2026-06-01"),
};

function urlsOf(built: Awaited<ReturnType<typeof buildModel>>): string[] {
  return built.site.pages.map((page) => page.url);
}

test("approved content publishes now and scheduled content waits for its as-of day", async () => {
  const parent = mkdtempSync(join(tmpdir(), "editorial-schedule-"));
  try {
    const { site, theme } = editorialSite(parent, PAGES);
    const plain = await buildModel(site);
    const bodyOf = (file: string): string => {
      const page = plain.site.pages.find((candidate) => candidate.source.file === file);
      assert.ok(page, `${file} is in the model`);
      return page.markdown;
    };
    const approval = (snapshot: string) => ({
      actor: "grace",
      roles: ["reviewer"],
      at: "2026-05-01",
      decision: "approved" as const,
      snapshot,
    });
    writeEditorialLock(site, [
      {
        page: "guide/install.md",
        state: "approved",
        reviewers: ["grace"],
        approvals: [approval(editorialSnapshot(bodyOf("guide/install.md")))],
      },
      {
        page: "blog/post.md",
        state: "scheduled",
        reviewers: ["grace"],
        approvals: [approval(editorialSnapshot(bodyOf("blog/post.md")))],
      },
    ]);

    const before = await buildModel(site, { asOf: "2026-05-31" });
    assert.deepEqual(before.diagnostics, []);
    assert.deepEqual(urlsOf(before), ["/guide/install/"]);
    assert.equal(before.site.editorial?.counts.byState.scheduled, 1);
    assert.deepEqual(
      before.site.editorial?.withheld.map(({ source, reason, schedule }) => ({ source, reason, schedule })),
      [{ source: "blog/post.md", reason: "scheduled", schedule: "2026-06-01" }],
    );

    const after = await buildModel(site, { asOf: "2026-06-01" });
    assert.deepEqual(after.diagnostics, []);
    assert.deepEqual(urlsOf(after).sort(), ["/blog/post/", "/guide/install/"]);
    const post = after.site.pages.find((page) => page.source.file === "blog/post.md");
    assert.equal(post?.editorial?.state, "scheduled");
    assert.equal(post?.editorial?.schedule, "2026-06-01", "front matter supplies the schedule");
    assert.equal(post?.editorial?.required, 1);

    const outBefore = join(parent, "out-before");
    await build({ root: site, out: outBefore, themeRoot: theme, defaultLayout: "doc", asOf: "2026-05-31" });
    assert.match(readFileSync(join(outBefore, "guide/install/index.html"), "utf8"), /Install the package\./);
    assert.throws(() => readFileSync(join(outBefore, "blog/post/index.html")), /ENOENT/);

    const outAfter = join(parent, "out-after");
    await build({ root: site, out: outAfter, themeRoot: theme, defaultLayout: "doc", asOf: "2026-06-01" });
    assert.match(readFileSync(join(outAfter, "blog/post/index.html"), "utf8"), /The release is out\./);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a build without as-of waits, and a bad front matter date is positioned at the page", async () => {
  const parent = mkdtempSync(join(tmpdir(), "editorial-no-as-of-"));
  try {
    const { site } = editorialSite(parent, PAGES);
    writeEditorialLock(site, [
      { page: "blog/post.md", state: "scheduled", reviewers: ["grace"], approvals: [] },
      { page: "guide/install.md", state: "approved", reviewers: ["grace"], approvals: [] },
      { page: "missing.md", state: "draft" },
    ]);

    const noAsOf = await buildModel(site);
    assert.ok(noAsOf.diagnostics.some((finding) => finding.id === "editorial.as-of" && finding.severity === "warning"));
    assert.deepEqual(
      noAsOf.site.editorial?.withheld.map(({ source, reason }) => ({ source, reason })),
      [
        { source: "blog/post.md", reason: "approval" },
        { source: "guide/install.md", reason: "approval" },
      ],
      "an approval is required, and a scheduled page without a day waits",
    );
    assert.ok(noAsOf.diagnostics.some((finding) => finding.id === "editorial.unknown-page" && finding.message.includes("missing.md")));

    writeFileSync(join(site, "blog/post.md"), markdownPage("Post", "The release is out.", "editorial:\n  schedule: June 1"));
    writeFileSync(join(site, "editorial.lock.json"), JSON.stringify({ version: 1, pages: [{ page: "blog/post.md", state: "scheduled", approvals: [{ actor: "grace", roles: ["reviewer"], at: "2026-05-01", decision: "approved", snapshot: "a".repeat(64) }] }] }));
    const bad = await buildModel(site, { asOf: "2026-06-01" });
    const finding = bad.diagnostics.find((candidate) => candidate.id === "editorial.date");
    assert.ok(finding);
    assert.equal(finding.pos?.file, "blog/post.md");
    assert.ok((finding.pos?.line ?? 0) >= 1);
    assert.ok(bad.site.editorial?.withheld.some(({ source }) => source === "blog/post.md"));
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
