// acc-029-editorial-workflow-9: every transition records its actor, time input, reason, and snapshot, and replaying the same input produces the same state and output
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { EditorialEntry } from "../../src/contracts/index.ts";
import { replay } from "../../src/editorial/index.ts";
import { build } from "../../src/pipeline/build.ts";
import { editorialSite, markdownPage, writeEditorialLock } from "./editorial-fixture.ts";

const POS = { file: "reviews/page.json", line: 4, column: 1, endLine: 4, endColumn: 2 };
const SNAPSHOT = "b".repeat(64);

const MOVES = [
  { to: "in-review", actor: "ada", at: "2026-01-01", reason: "Ready.", snapshot: SNAPSHOT },
  { to: "changes-requested", actor: "grace", at: "2026-01-02", reason: "Name the version.", snapshot: SNAPSHOT },
  { to: "in-review", actor: "ada", at: "2026-01-03", reason: "Version named.", snapshot: SNAPSHOT },
  { to: "approved", actor: "grace", at: "2026-01-04", reason: "Reviewed.", snapshot: SNAPSHOT },
  { to: "scheduled", actor: "ada", at: "2026-01-05", reason: "Publish Monday.", snapshot: SNAPSHOT, schedule: "2026-06-01" },
] as const;

test("a replay of the same transitions gives the same state, history, and build output", async () => {
  const start: EditorialEntry = { page: "guide/install.md", state: "draft" };
  const first = replay(start, MOVES, { pos: POS });
  const second = replay(start, MOVES, { pos: POS });
  assert.deepEqual(first.diagnostics, []);
  assert.deepEqual(second.entry, first.entry);
  assert.equal(JSON.stringify(second.entry), JSON.stringify(first.entry));
  assert.equal(first.entry.state, "scheduled");
  assert.equal(first.entry.schedule, "2026-06-01");
  assert.equal(first.entry.history?.length, 5);
  assert.deepEqual(first.entry.history?.[1], {
    from: "in-review",
    to: "changes-requested",
    actor: "grace",
    at: "2026-01-02",
    reason: "Name the version.",
    snapshot: SNAPSHOT,
  });

  const parent = mkdtempSync(join(tmpdir(), "editorial-replay-"));
  try {
    const { site, theme } = editorialSite(parent, {
      "_data/editorial-policy.yml": ["default:", "  required: 1", ""].join("\n"),
      "guide/install.md": markdownPage("Install", "Replay canary 1927."),
    });
    writeEditorialLock(site, [first.entry]);
    const hashes: string[] = [];
    const queues: string[] = [];
    for (const name of ["out-a", "out-b"]) {
      const out = join(parent, name);
      await build({ root: site, out, themeRoot: theme, defaultLayout: "doc", asOf: "2026-01-01" });
      const manifest = JSON.parse(readFileSync(join(out, ".mizzen/manifest.json"), "utf8")) as { build: { hash: string } };
      hashes.push(manifest.build.hash);
      queues.push(readFileSync(join(out, "editorial-queue.json"), "utf8"));
    }
    assert.equal(hashes[0], hashes[1], "the same replay gives the same build hash");
    assert.equal(queues[0], queues[1]);
    const queue = JSON.parse(queues[0]!) as { entries: { state: string; published: boolean; reason?: string; approvals: number }[] };
    assert.deepEqual(queue.entries.map((entry) => ({ state: entry.state, published: entry.published, reason: entry.reason, approvals: entry.approvals })), [
      { state: "scheduled", published: false, reason: "approval", approvals: 0 },
    ]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a refusal in the middle of a replay keeps the last valid state and positions the finding", () => {
  const start: EditorialEntry = { page: "guide/install.md", state: "draft" };
  const refused = replay(
    start,
    [
      MOVES[0],
      MOVES[1],
      { to: "approved", actor: "grace", at: "2026-01-04", snapshot: SNAPSHOT },
    ],
    { pos: POS },
  );
  assert.equal(refused.entry.state, "changes-requested");
  assert.equal(refused.entry.history?.length, 2);
  assert.equal(refused.diagnostics[0]?.id, "editorial.transition");
  assert.deepEqual(refused.diagnostics[0]?.pos, POS);
  assert.equal(refused.diagnostics[0]?.message.includes("changes-requested"), true);
});
