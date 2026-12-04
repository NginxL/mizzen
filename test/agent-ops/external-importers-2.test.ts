// acc-029-external-importers-2: a Notion fixture preserves supported content and reports unsupported blocks at a source location
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { notionImporter } from "../../src/import/external.ts";
import { readImportSource } from "../../src/import/source.ts";

const FIXTURE = fileURLToPath(new URL("../../fixtures/external-importers/notion", import.meta.url));

test("Notion pages, hierarchy, blocks, and assets become Mizzen inputs", async () => {
  const outcome = await notionImporter.import(readImportSource(FIXTURE));

  assert.deepEqual(
    outcome.pages.map((page) => [page.source, page.destination]),
    [
      ["Guide/Intro.md", "guide/intro.md"],
      ["Guide/Setup.md", "guide/setup.md"],
      ["Private.md", "private.md"],
    ],
  );
  const intro = outcome.pages[0]!;
  assert.match(intro.contents, /^---\ntitle: "Intro"\nvisibility: "public"\n---\n/);
  assert.match(intro.contents, /# Intro/);
  assert.match(intro.contents, /!\[Diagram\]\(\/assets\/diagram\.svg\)/, "the pinned content keeps its image reference");

  assert.ok(outcome.navigation);
  assert.match(outcome.navigation.contents, /title: Guide/);
  assert.match(outcome.navigation.contents, /url: \/guide\/intro\//);
  assert.match(outcome.navigation.contents, /url: \/guide\/setup\//);

  assert.deepEqual(
    outcome.files.map(({ path, kind }) => [path, kind]),
    [
      ["bundle.json", "config"],
      ["Guide/Intro.md", "content"],
      ["Guide/Setup.md", "content"],
      ["Private.md", "content"],
      ["assets/diagram.svg", "asset"],
    ],
  );
  assert.equal(outcome.assets.length, 1);
  assert.match(outcome.assets[0]!.destination, /^assets\/[0-9a-f]{16}-diagram\.svg$/);

  const unsupported = outcome.diagnostics.find(({ id }) => id === "import.block-unsupported");
  assert.ok(unsupported, "the unsupported block is reported");
  assert.equal(unsupported.severity, "warning");
  assert.deepEqual(
    [unsupported.pos?.file, unsupported.pos?.line],
    ["Guide/Intro.md", 7],
    "the finding names the pinned page and its source line",
  );
  assert.match(unsupported.message, /synced_block/);
  assert.match(unsupported.message, /copy the synced notes into this page/);
});
