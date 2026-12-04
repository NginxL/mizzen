// acc-029-authoring-studio-5: the schema's fields and positioned findings reach the client, and an invalid front matter edit never replaces healthy source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { editStudioFrontMatter, readStudioFrontMatter, startStudioSession } from "../../src/authoring/studio.ts";
import { cleanupStudio, copyStudioFixture, STUDIO_IDENTITY, studioPolicy } from "../authoring-studio-fixture.ts";

test("front matter fields are exposed and an invalid value is refused with a positioned diagnostic", async () => {
  const root = copyStudioFixture();
  try {
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const read = await readStudioFrontMatter(session, "/docs/guide/");
    assert.equal(read.source, "docs/guide.md");
    assert.deepEqual(read.diagnostics, []);
    const title = read.fields.find((field) => field.name === "title");
    assert.equal(title?.required, false);
    assert.equal(title?.value, "Guide");
    assert.equal(read.fields.find((field) => field.name === "lang")?.type, "string");

    const page = join(root, read.source);
    const original = readFileSync(page, "utf8");
    const invalid = await editStudioFrontMatter(session, {
      page: "/docs/guide/",
      snapshot: read.snapshot,
      sourceHash: read.sourceHash,
      values: { title: "Guide", lang: "not a language!" },
    });
    assert.equal(invalid.status, "invalid");
    assert.ok((invalid.diagnostics ?? []).some((diagnostic) => diagnostic.severity === "error"));
    assert.ok((invalid.diagnostics ?? []).every((diagnostic) => diagnostic.pos !== undefined));
    assert.equal(readFileSync(page, "utf8"), original, "invalid front matter never replaces healthy source");

    const valid = await editStudioFrontMatter(session, {
      page: "/docs/guide/",
      snapshot: read.snapshot,
      sourceHash: read.sourceHash,
      values: { title: "The Guide", lang: "en" },
    });
    assert.equal(valid.status, "saved", JSON.stringify(valid.diagnostics));
    const saved = readFileSync(page, "utf8");
    assert.match(saved, /^---\ntitle: The Guide\n/);
    assert.ok(saved.endsWith("# Guide {#guide}\n\nThe guide starts here.\n\n## Install {#install}\n\nRun the installer.\n"));
  } finally {
    cleanupStudio(root);
  }
});
