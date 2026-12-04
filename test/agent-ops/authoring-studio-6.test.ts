// acc-029-authoring-studio-6: an asset is validated by type, size, name, and destination; an unapproved overwrite, an escaping path, and a symlink are denied while the existing file stays intact.
import assert from "node:assert/strict";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addStudioAsset, startStudioSession } from "../../src/authoring/studio.ts";
import { cleanupStudio, copyStudioFixture, STUDIO_IDENTITY, studioPolicy } from "../authoring-studio-fixture.ts";

test("valid assets are added and unapproved overwrites, bad types, and escaping destinations are denied", async () => {
  const root = copyStudioFixture();
  try {
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const existing = readFileSync(join(root, "assets/mark.svg"), "utf8");

    const overwrite = await addStudioAsset(session, { path: "assets/mark.svg", snapshot: session.snapshot.id, content: "<svg></svg>" });
    assert.equal(overwrite.status, "denied");
    assert.equal(readFileSync(join(root, "assets/mark.svg"), "utf8"), existing);

    const badType = await addStudioAsset(session, { path: "assets/tool.exe", snapshot: session.snapshot.id, content: "MZ" });
    assert.equal(badType.status, "invalid");

    const escape = await addStudioAsset(session, { path: "../outside.svg", snapshot: session.snapshot.id, content: "<svg></svg>" });
    assert.equal(escape.status, "denied");

    const outside = join(root, "outside.svg");
    writeFileSync(outside, "<svg>outside</svg>\n");
    symlinkSync(outside, join(root, "assets/link.svg"));
    const linked = await addStudioAsset(session, { path: "assets/link.svg", snapshot: session.snapshot.id, content: "<svg>new</svg>", replace: true });
    assert.equal(linked.status, "denied");
    assert.equal(readFileSync(outside, "utf8"), "<svg>outside</svg>\n");

    const added = await addStudioAsset(session, { path: "assets/extra.json", snapshot: session.snapshot.id, content: '{"ok":true}\n' });
    assert.equal(added.status, "saved", added.reason);
    assert.equal(added.path, "assets/extra.json");
    assert.equal(added.size, 12);
    assert.ok(existsSync(join(root, "assets/extra.json")));

    const replaced = await addStudioAsset(session, { path: "assets/mark.svg", snapshot: session.snapshot.id, content: "<svg>replaced</svg>", replace: true });
    assert.equal(replaced.status, "saved");
    assert.equal(replaced.replaced, true);
  } finally {
    cleanupStudio(root);
  }
});
