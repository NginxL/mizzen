// acc-029-external-importers-3: a Confluence custom macro survives as an unresolved item with actionable report context
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli/index.ts";
import { confluenceImporter } from "../../src/import/external.ts";
import { readImportSource } from "../../src/import/source.ts";

const FIXTURE = fileURLToPath(new URL("../../fixtures/external-importers/confluence", import.meta.url));

test("Confluence spaces, pages, attachments, and supported macros import while a custom macro stays unresolved", async () => {
  const outcome = await confluenceImporter.import(readImportSource(FIXTURE));

  assert.deepEqual(
    outcome.pages.map((page) => [page.source, page.destination]),
    [
      ["Space/Home.md", "space/home.md"],
      ["Space/Setup.md", "space/setup.md"],
    ],
  );
  assert.match(outcome.pages[0]!.contents, /Issue list: PROJ-1, PROJ-2/, "the macro's pinned text survives the migration");
  assert.match(outcome.navigation?.contents ?? "", /title: Space/);
  assert.equal(outcome.assets.length, 1, "the space attachment is copied");
  assert.match(outcome.assets[0]!.destination, /^assets\/[0-9a-f]{16}-diagram\.svg$/);

  const findings = outcome.diagnostics.map(({ id, severity, pos, message }) => [id, severity, pos?.file, pos?.line, message] as const);
  assert.deepEqual(
    findings.map(([id, severity, file, line]) => [id, severity, file, line]),
    [["import.macro-unresolved", "warning", "Space/Home.md", 7]],
    "a supported block is not reported and the custom macro is",
  );
  const [, , , , message] = findings[0]!;
  assert.match(message, /jira/);
  assert.match(message, /recreate the issue list by hand/);

  const status = await main(["import", "confluence", FIXTURE], { log: () => {}, error: () => {} });
  assert.equal(status, 0, "an unresolved macro is a manual item, not a failed import");
});
