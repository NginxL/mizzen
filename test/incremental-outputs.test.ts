// A one-record change on a data site: the build reuses every other page and its cache entry shares files with the
// output instead of copying them, and the result is still exactly the clean build, byte for byte, however many times
// the record changes and however the cache is restored afterwards.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { write } from "../fixtures/data-large/generate.ts";
import { editOneRecord } from "../scripts/bench-data.ts";
import { build } from "../src/pipeline/build.ts";

const THEME = fileURLToPath(new URL("../../lateen", import.meta.url));
const RECORDS = 12;

/** Every file under `dir` as path to bytes, so two builds compare byte for byte. */
function snapshot(dir: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rel of readdirSync(dir, { recursive: true }) as string[]) {
    const abs = join(dir, rel);
    if (statSync(abs).isFile()) map.set(rel.split("\\").join("/"), readFileSync(abs).toString("latin1"));
  }
  return map;
}

test("one-record builds equal the clean build byte for byte, reuse the other pages, and survive a cache restore", async () => {
  const parent = mkdtempSync(join(tmpdir(), "incremental-outputs-"));
  try {
    const root = join(parent, "site");
    write(root, RECORDS);
    const out = join(parent, "out");
    const cacheDir = join(parent, "cache");
    const options = { root, out, themeRoot: THEME, defaultLayout: "doc", cache: true, cacheDir } as const;

    const first = await build(options);
    assert.equal(first.cachedPages, 0);
    assert.ok(first.renderedPages > RECORDS, "every record page and the list pages render");

    for (const edit of [1, 2]) {
      editOneRecord(root, RECORDS, edit);
      const next = await build(options);
      assert.equal(next.renderedPages, 1, `edit ${edit}: only the edited record's page renders`);
      assert.equal(next.cachedPages, first.renderedPages - 1, `edit ${edit}: every other page is reused`);
      const clean = join(parent, `clean-${edit}`);
      await build({ root, out: clean, themeRoot: THEME, defaultLayout: "doc" });
      assert.deepEqual(snapshot(out), snapshot(clean), `edit ${edit}: the incremental output is the clean output`);
    }

    // Nothing changed: the whole build comes back from the cache entry, which must hold exactly the last output even
    // though the files were shared with an output folder that a later build replaced.
    const before = snapshot(out);
    const restored = await build({ ...options, out: join(parent, "restored") });
    assert.equal(restored.renderedPages, 0);
    assert.deepEqual(snapshot(join(parent, "restored")), before);
    assert.deepEqual(snapshot(out), before, "restoring leaves the earlier output alone");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
