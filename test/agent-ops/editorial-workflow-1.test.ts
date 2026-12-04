// acc-029-editorial-workflow-1: draft, in-review, changes-requested, approved, and scheduled are explicit states, and an invalid move is positioned and leaves the state intact
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { EditorialEntry } from "../../src/contracts/index.ts";
import { EDITORIAL_TRANSITIONS, readEditorialLock, transition, validEditorialDate } from "../../src/editorial/index.ts";
import { editorialEntry } from "./editorial-fixture.ts";

const POS = { file: "reviews/page.json", line: 3, column: 5, endLine: 3, endColumn: 9 };

test("the five states form one chain and every transition records actor, time, reason, and snapshot", () => {
  assert.deepEqual(Object.keys(EDITORIAL_TRANSITIONS).sort(), [
    "approved",
    "changes-requested",
    "draft",
    "in-review",
    "scheduled",
  ]);

  let entry: EditorialEntry = editorialEntry({ page: "guide/install.md", state: "draft" });
  const moves = [
    { to: "in-review", actor: "ada", reason: "Ready for review." },
    { to: "changes-requested", actor: "grace", reason: "Name the version." },
    { to: "in-review", actor: "ada", reason: "Version named." },
    { to: "approved", actor: "grace", reason: "Reviewed." },
    { to: "scheduled", actor: "ada", reason: "Publish Monday.", schedule: "2026-02-02" },
  ] as const;
  for (const [index, move] of moves.entries()) {
    const moved = transition(entry, { ...move, at: "2026-01-0" + (index + 1), snapshot: "a".repeat(64) }, { pos: POS });
    assert.deepEqual(moved.diagnostics, []);
    entry = moved.entry;
  }

  assert.equal(entry.state, "scheduled");
  assert.equal(entry.schedule, "2026-02-02");
  assert.deepEqual(
    entry.history?.map(({ from, to }) => `${from}->${to}`),
    ["draft->in-review", "in-review->changes-requested", "changes-requested->in-review", "in-review->approved", "approved->scheduled"],
  );
  assert.deepEqual(entry.history?.[1], {
    from: "in-review",
    to: "changes-requested",
    actor: "grace",
    at: "2026-01-02",
    reason: "Name the version.",
    snapshot: "a".repeat(64),
  });
});

test("an invalid move is refused with a positioned diagnostic and the current state stays intact", () => {
  const entry = editorialEntry({ page: "guide/install.md", state: "draft" });
  const refused = transition(entry, { to: "approved", actor: "ada", at: "2026-01-02" }, { pos: POS });
  assert.equal(refused.entry, entry);
  assert.equal(refused.diagnostics.length, 1);
  assert.equal(refused.diagnostics[0]?.id, "editorial.transition");
  assert.deepEqual(refused.diagnostics[0]?.pos, POS);
  assert.match(refused.diagnostics[0]?.message ?? "", /draft/);
  assert.match(refused.diagnostics[0]?.help ?? "", /in-review/);
  assert.equal(entry.state, "draft");
  assert.equal(entry.history, undefined);

  const backwards = transition(editorialEntry({ page: "a.md", state: "approved" }), {
    to: "draft",
    actor: "ada",
    at: "2026-01-02",
  });
  assert.equal(backwards.diagnostics[0]?.id, "editorial.transition");
});

test("an actor, a real day, and a schedule are required, and a refusal keeps the entry", () => {
  const entry = editorialEntry({ page: "guide/install.md", state: "draft" });
  const noActor = transition(entry, { to: "in-review", actor: " ", at: "2026-01-02" });
  assert.deepEqual(noActor.diagnostics.map((finding) => finding.id), ["editorial.actor"]);
  assert.equal(noActor.entry, entry);

  const badDay = transition(entry, { to: "in-review", actor: "ada", at: "2026-02-30" });
  assert.deepEqual(badDay.diagnostics.map((finding) => finding.id), ["editorial.date"]);
  assert.equal(badDay.entry, entry);

  const noSchedule = transition(editorialEntry({ page: "a.md", state: "approved" }), {
    to: "scheduled",
    actor: "ada",
    at: "2026-01-02",
  });
  assert.deepEqual(noSchedule.diagnostics.map((finding) => finding.id), ["editorial.schedule"]);

  assert.equal(validEditorialDate("2026-02-28"), true);
  assert.equal(validEditorialDate("2026-02-29"), false);
  assert.equal(validEditorialDate("2026-2-01"), false);
});

test("the lock is the public input for all five states, and a malformed record is positioned at the file", async () => {
  const root = mkdtempSync(join(tmpdir(), "editorial-lock-"));
  try {
    const pages: EditorialEntry[] = [
      editorialEntry({ page: "a.md", state: "draft" }),
      editorialEntry({ page: "b.md", state: "in-review", reviewers: ["grace"] }),
      editorialEntry({ page: "c.md", state: "changes-requested" }),
      editorialEntry({ page: "d.md", state: "approved" }),
      editorialEntry({ page: "e.md", state: "scheduled", schedule: "2026-02-02" }),
    ];
    writeFileSync(join(root, "editorial.lock.json"), `${JSON.stringify({ version: 1, pages }, null, 2)}\n`);
    const read = await readEditorialLock(root);
    assert.deepEqual(read.diagnostics, []);
    assert.deepEqual(read.lock?.pages, pages);

    writeFileSync(join(root, "editorial.lock.json"), JSON.stringify({ version: 1, pages: [{ page: "a.md", state: "published" }] }));
    const bad = await readEditorialLock(root);
    assert.equal(bad.lock?.pages.length, 0);
    assert.equal(bad.diagnostics[0]?.id, "editorial.lock-invalid");
    assert.equal(bad.diagnostics[0]?.pos?.file, "editorial.lock.json");

    writeFileSync(join(root, "editorial.lock.json"), JSON.stringify({ version: 2, pages: [] }));
    assert.equal((await readEditorialLock(root)).diagnostics[0]?.id, "editorial.lock-invalid");

    writeFileSync(join(root, "editorial.lock.json"), "{");
    assert.equal((await readEditorialLock(root)).diagnostics[0]?.id, "editorial.lock-invalid");

    writeFileSync(join(root, "editorial.lock.json"), JSON.stringify({ version: 1, pages: [{ page: "a.md", state: "draft" }, { page: "a.md", state: "draft" }] }));
    const duplicate = await readEditorialLock(root);
    assert.equal(duplicate.lock?.pages.length, 1);
    assert.equal(duplicate.diagnostics[0]?.id, "editorial.lock-duplicate");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
