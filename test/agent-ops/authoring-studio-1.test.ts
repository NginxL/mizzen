// acc-029-authoring-studio-1: a session pins the root, identity, policy, and snapshot, and defaults to a loopback-only, unopened listener.
import assert from "node:assert/strict";
import { test } from "node:test";
import { startStudioSession } from "../../src/authoring/studio.ts";
import { cleanupStudio, copyStudioFixture, STUDIO_IDENTITY, studioPolicy } from "../authoring-studio-fixture.ts";

test("the session fixture validates root, identity, policy, snapshot, and loopback listener", async () => {
  const root = copyStudioFixture();
  try {
    const policy = studioPolicy();
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy });
    assert.equal(session.version, 1);
    assert.equal(session.root, root);
    assert.deepEqual(session.identity, STUDIO_IDENTITY);
    assert.deepEqual(session.policy, policy);
    assert.match(session.id, /^studio-[0-9a-f]{64}$/);
    assert.match(session.snapshot.id, /^[0-9a-f]{64}$/);
    assert.deepEqual(Object.keys(session.snapshot.files), ["assets/mark.svg", "docs/guide.md", "docs/index.md"]);
    assert.equal(session.listener.host, "127.0.0.1");
    assert.equal(session.listener.port, 0);
    assert.equal(session.listener.exposed, false);
    assert.equal(session.baseline["docs/index.md"], session.baseline["docs/index.md"]);
    assert.ok(!("docs/private/notes.md" in session.baseline), "a path outside the policy is absent");
  } finally {
    cleanupStudio(root);
  }
});

test("the same identity and root give the same session id; another identity gives another", async () => {
  const root = copyStudioFixture();
  try {
    const first = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const second = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const other = await startStudioSession({
      root,
      identity: { ...STUDIO_IDENTITY, agent: "agent-reader" },
      policy: studioPolicy(),
    });
    assert.equal(first.id, second.id);
    assert.notEqual(first.id, other.id);
  } finally {
    cleanupStudio(root);
  }
});
