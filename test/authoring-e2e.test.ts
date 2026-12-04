import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { authoringExportOf } from "../src/authoring/export.ts";
import { parseAuthoringDraft, validateAuthoringDraft } from "../src/authoring/draft.ts";
import { authoringPreview } from "../src/authoring/preview.ts";
import { authoringProposalOf } from "../src/authoring/proposal.ts";
import { authoringVerify } from "../src/authoring/verify.ts";
import { writeAuthoringDraft } from "../src/authoring/write.ts";
import { build } from "../src/pipeline/build.ts";
import { createHash } from "node:crypto";
import { editStudioBlock, listStudio, previewStudioPage, readStudioBlock, startStudioSession } from "../src/authoring/studio.ts";
import { cleanupStudio, copyStudioFixture, STUDIO_IDENTITY, studioPolicy } from "./authoring-studio-fixture.ts";
import { approvalFor, cleanup, copyFixture, fixtureDraft, onlyTask, reportOf, tasksOf, themeRootOf, writePolicy } from "./authoring-fixture.ts";

test("#1416 an undocumented API goes from gap to citation, example, proposal, and closed coverage", async () => {
  const root = copyFixture();
  try {
    const { site, report: before } = await reportOf(root);
    const initial = before.matches.find((match) => match.item === "symbol:parseWidget");
    assert.equal(initial?.state, "missing", "the fixture starts with the API undocumented");
    assert.ok(before.gaps.some((gap) => gap.item === "symbol:parseWidget"));

    const { tasks } = await tasksOf(root, { items: ["symbol:parseWidget"] });
    const task = onlyTask(tasks);
    const exported = await authoringExportOf({ task, site, root });
    assert.deepEqual(exported.problems, []);
    assert.ok((exported.exported?.pack.markdown.length ?? 0) > 0);

    const parsed = parseAuthoringDraft(fixtureDraft());
    assert.deepEqual(parsed.problems, []);
    const draft = parsed.draft!;
    const validation = validateAuthoringDraft(draft, task, site);
    assert.equal(validation.ok, true, JSON.stringify(validation.problems));
    assert.equal(validation.uncited.length, 0);
    assert.ok(validation.citations.length > 0);

    const preview = await authoringPreview({ root, site, task, draft, themeRoot: themeRootOf(root), version: "0.2.7" });
    assert.ok(preview.page !== undefined);
    assert.match(preview.page!.html, /returns the lowercase widget id/);
    assert.equal(preview.write, "requires-approval");

    const verification = await authoringVerify({ root, site, task, draft, themeRoot: themeRootOf(root), version: "0.2.7" });
    assert.equal(verification.verdict, "proved", verification.failures.join(" "));
    assert.equal(verification.proof?.gapClosed, true);

    const proposal = authoringProposalOf(task, verification, draft, preview);
    assert.equal(proposal.noop, false);
    assert.deepEqual(proposal.files.map((file) => file.path), ["docs/reference/parse-widget.md"]);
    assert.match(proposal.body, /Closes|authoring|Proof/);
    assert.ok(proposal.remainingQuestions.some((question) => question.id === "audience-version"));

    const policy = writePolicy();
    const written = await writeAuthoringDraft({
      root,
      site,
      task,
      draft,
      themeRoot: themeRootOf(root),
      policy,
      approval: approvalFor(policy, task.task.snapshot.id),
      version: "0.2.7",
    });
    assert.equal(written.written, true);
    const page = join(root, "docs/reference/parse-widget.md");
    assert.ok(existsSync(page));
    assert.equal(readFileSync(page, "utf8"), proposal.files[0]?.content);

    // The simulated merge: the page is in the site now, so the next surface report has no gap for it.
    const { site: afterSite, report: after } = await reportOf(root);
    assert.equal(after.matches.find((match) => match.item === "symbol:parseWidget")?.state, "complete");
    assert.ok(!after.gaps.some((gap) => gap.item === "symbol:parseWidget"));
    assert.ok(after.coverage.counts.documented > before.coverage.counts.documented);

    const out = join(root, "_site");
    const built = await build({ root, out, themeRoot: themeRootOf(root), defaultLayout: "doc" });
    assert.deepEqual(built.diagnostics.filter((diagnostic) => diagnostic.severity === "error"), []);
    assert.ok(existsSync(join(out, "reference/parse-widget/index.html")));
    assert.ok(afterSite.pages.some((entry) => entry.source.file === "docs/reference/parse-widget.md"));
  } finally {
    cleanup(root);
  }
});

// acc-029-authoring-studio: one fixture reads a page, edits a block, previews the page, and rejects a stale and an unauthorized write through the package entry.
test("#1913 the same authorized fixture preserves source, proves exact spans, and rejects stale or unauthorized writes", async () => {
  const root = copyStudioFixture();
  try {
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const listing = await listStudio(session);
    const page = listing.pages.find((candidate) => candidate.source === "docs/index.md");
    assert.ok(page !== undefined);
    assert.equal(page.blocks.find((block) => block.id === "edit-me")?.span.file, "docs/index.md");

    const read = await readStudioBlock(session, { page: "/docs/", block: "edit-me" });
    assert.equal(read.context?.markdown, "This paragraph is edited by the studio.");
    const file = join(root, read.context!.source);
    const before = readFileSync(file, "utf8");
    const saved = await editStudioBlock(session, {
      page: "/docs/",
      block: "edit-me",
      snapshot: read.snapshot,
      sourceHash: createHash("sha256").update(before).digest("hex"),
      expected: read.context!.markdown,
      replacement: "The end-to-end fixture changed this paragraph.",
    });
    assert.equal(saved.status, "saved", saved.reason);
    assert.equal(readFileSync(file, "utf8"), before.replace(read.context!.markdown, "The end-to-end fixture changed this paragraph."));

    const preview = await previewStudioPage(session, { page: "/docs/" });
    assert.equal(preview.status, "built", JSON.stringify(preview.diagnostics));
    assert.match(preview.preview?.html ?? "", /The end-to-end fixture changed this paragraph\./);

    writeFileSync(file, readFileSync(file, "utf8").replace("The end-to-end fixture changed this paragraph.", "Another process wrote here."));
    const stale = await editStudioBlock(session, {
      page: "/docs/",
      block: "edit-me",
      snapshot: read.snapshot,
      sourceHash: createHash("sha256").update(before.replace(read.context!.markdown, "The end-to-end fixture changed this paragraph.")).digest("hex"),
      expected: "The end-to-end fixture changed this paragraph.",
      replacement: "Stale must not write.",
    });
    assert.equal(stale.status, "stale");

    const deniedSession = await startStudioSession({
      root,
      identity: STUDIO_IDENTITY,
      policy: studioPolicy({ capabilities: { read: true, write: false, execute: false, network: false, publish: false } }),
    });
    const denied = await editStudioBlock(deniedSession, {
      page: "/docs/",
      block: "edit-me",
      snapshot: read.snapshot,
      sourceHash: createHash("sha256").update(readFileSync(file, "utf8")).digest("hex"),
      expected: "Another process wrote here.",
      replacement: "Unauthorized must not write.",
    });
    assert.equal(denied.status, "denied");
    assert.equal(readFileSync(file, "utf8").includes("Unauthorized must not write."), false);
  } finally {
    cleanupStudio(root);
  }
});
