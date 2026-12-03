// acc-029-authoring-studio-9: reads, saves, and publish proposals are identity- and policy-checked; a successful save has one receipt, and a denied operation writes nothing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { editStudioBlock, listStudio, proposeStudioPublish, readStudioBlock, startStudioSession } from "../../src/authoring/studio.ts";
import { sha256 } from "../../src/data/lock.ts";
import { accessPolicyFingerprint } from "../../src/permissions/policy.ts";
import { cleanupStudio, copyStudioFixture, STUDIO_IDENTITY, studioPolicy } from "../authoring-studio-fixture.ts";

test("a save produces one receipt with the actor, policy, and both hashes", async () => {
  const root = copyStudioFixture();
  try {
    const policy = studioPolicy();
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy });
    const read = await readStudioBlock(session, { page: "/docs/", block: "edit-me" });
    assert.ok(read.context !== undefined);
    const page = join(root, read.context.source);
    const before = readFileSync(page, "utf8");
    const result = await editStudioBlock(session, {
      page: "/docs/",
      block: "edit-me",
      snapshot: read.snapshot,
      sourceHash: sha256(before),
      expected: read.context.markdown,
      replacement: "A receipted change.",
    });
    assert.equal(result.status, "saved", result.reason);
    assert.match(result.receipt?.id ?? "", /^[0-9a-f]{64}$/);
    assert.equal(result.receipt?.action, "save-block");
    assert.equal(result.receipt?.actor, STUDIO_IDENTITY.agent);
    assert.equal(result.receipt?.path, read.context.source);
    assert.equal(result.receipt?.beforeHash, sha256(before));
    assert.equal(result.receipt?.afterHash, sha256(readFileSync(page, "utf8")));
    assert.equal(result.receipt?.policy, accessPolicyFingerprint(policy));
  } finally {
    cleanupStudio(root);
  }
});

test("a denied write fails safely and a read policy hides the page", async () => {
  const root = copyStudioFixture();
  try {
    const denied = studioPolicy({
      capabilities: { read: true, write: false, execute: false, network: false, publish: false },
    });
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: denied });
    const read = await readStudioBlock(session, { page: "/docs/", block: "edit-me" });
    assert.ok(read.context !== undefined);
    const page = join(root, read.context.source);
    const before = readFileSync(page, "utf8");
    const result = await editStudioBlock(session, {
      page: "/docs/",
      block: "edit-me",
      snapshot: read.snapshot,
      sourceHash: sha256(before),
      expected: read.context.markdown,
      replacement: "Must not land.",
    });
    assert.equal(result.status, "denied");
    assert.equal(readFileSync(page, "utf8"), before, "a denied save writes nothing");

    const hidden = studioPolicy({ read: { public: true, audiences: [], pages: [] } });
    const hiddenSession = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: hidden });
    const listing = await listStudio(hiddenSession);
    assert.deepEqual(listing.pages, []);
  } finally {
    cleanupStudio(root);
  }
});

test("a publish proposal needs the publish capability and never merges or deploys", async () => {
  const root = copyStudioFixture();
  try {
    const closed = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const denied = await proposeStudioPublish(closed, { paths: ["docs/index.md"] });
    assert.equal(denied.allowed, false);
    assert.deepEqual(denied.paths, []);

    const openPolicy = studioPolicy({
      capabilities: { read: true, write: true, execute: false, network: false, publish: true },
    });
    const open = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: openPolicy });
    const proposal = await proposeStudioPublish(open, { paths: ["docs/index.md", "docs/private/notes.md"] });
    assert.equal(proposal.allowed, true, proposal.reason);
    assert.deepEqual(proposal.paths, ["docs/index.md"]);
    assert.equal(proposal.decision.capability, "publish");
  } finally {
    cleanupStudio(root);
  }
});
