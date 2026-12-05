import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AcceptanceCase } from "./cases.ts";

const fixture = new URL("../../test/fixtures/verified-change/astro-collections-import/", import.meta.url);

export const astroCollectionsImport: AcceptanceCase = {
  id: "acc-030-astro-collections-import",
  title: "Import Astro content collections, schemas, references, and drafts with positioned diagnostics",
  run({ dir, mizzen }) {
    const expected = JSON.parse(readFileSync(new URL("expected.json", fixture), "utf8")) as {
      readonly config: string;
      readonly outputs: Readonly<Record<string, string>>;
      readonly pages: Readonly<Record<string, { readonly destination: string; readonly contents: string }>>;
    };

    const invalidSource = join(dir, "invalid-source");
    cpSync(new URL("source", fixture), invalidSource, { recursive: true });
    const preview = mizzen(["import", "astro", invalidSource], dir);
    assert.equal(preview.status, 1, `Expected invalid Astro source to exit 1:\n${preview.stdout}${preview.stderr}`);
    assert.match(preview.stdout, /src\/content\/blog\/broken\.md:3:1\s+astro\.record/);
    assert.match(preview.stdout, /src\/content\/blog\/broken\.md:4:1\s+astro\.reference/);
    assert.match(preview.stdout, /src\/content\/blog\/incomplete\.md:2:1\s+astro\.record/);
    assert.match(preview.stdout, /src\/content\/authors\/bad\.json:1:1\s+astro\.entry/);

    const validSource = join(dir, "source");
    cpSync(invalidSource, validSource, { recursive: true });
    rmSync(join(validSource, "src/content/blog/broken.md"));
    rmSync(join(validSource, "src/content/blog/incomplete.md"));
    rmSync(join(validSource, "src/content/authors/bad.json"));

    const outA = join(dir, "out-a");
    const outB = join(dir, "out-b");
    const runA = mizzen(["import", "astro", validSource, "--out", outA], dir);
    const runB = mizzen(["import", "astro", validSource, "--out", outB], dir);
    assert.equal(runA.status, 0, runA.stderr || runA.stdout);
    assert.equal(runB.status, 0, runB.stderr || runB.stdout);

    for (const rel of ["mizzen.yml", "_data/authors.yml", "blog/draft-note.md", "blog/first-post.md", "blog/diagram.svg"]) {
      assert.ok(existsSync(join(outA, rel)), `Missing ${rel}`);
      assert.equal(readFileSync(join(outA, rel), "utf8"), readFileSync(join(outB, rel), "utf8"), `Non-deterministic ${rel}`);
    }
    assert.equal(readFileSync(join(outA, "mizzen.yml"), "utf8"), expected.config);
    assert.equal(readFileSync(join(outA, "_data/authors.yml"), "utf8"), expected.outputs["_data/authors.yml"]);
    assert.equal(
      readFileSync(join(outA, "blog/draft-note.md"), "utf8"),
      expected.pages["src/content/blog/draft-note.md"]!.contents,
    );

    return "2 collections imported; astro.record at src/content/blog/broken.md:3:1; astro.reference at src/content/blog/broken.md:4:1";
  },
};
