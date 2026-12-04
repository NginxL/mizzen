// acc-029-external-importers-5: ReadMe pages, categories, and API references import, and a missing operation appears in migration fidelity data
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli/index.ts";
import { readmeImporter } from "../../src/import/external.ts";
import { readImportSource } from "../../src/import/source.ts";

const FIXTURE = fileURLToPath(new URL("../../fixtures/external-importers/readme", import.meta.url));

test("ReadMe categories and API pages import, and an operation the export lost is counted", async () => {
  const outcome = await readmeImporter.import(readImportSource(FIXTURE));

  assert.deepEqual(
    outcome.pages.map((page) => [page.source, page.destination]),
    [
      ["Docs/Intro.md", "docs/intro.md"],
      ["Reference/Users.md", "reference/users.md"],
      ["Reference/Orders.md", "reference/orders.md"],
    ],
  );
  assert.match(outcome.navigation?.contents ?? "", /title: Guides/);
  assert.match(outcome.navigation?.contents ?? "", /title: Reference/);
  assert.match(outcome.pages[1]!.contents, /## GET \/users/);

  assert.deepEqual(
    outcome.diagnostics.map(({ id, severity, pos, message }) => [id, severity, pos?.file, pos?.line, message] as const).map(([id, severity, file, line]) => [id, severity, file, line]),
    [["import.operation-missing", "warning", "Reference/Orders.md", 1]],
    "a present operation is not reported and a missing one is",
  );
  assert.match(outcome.diagnostics[0]!.message, /list-orders/);

  const logs: string[] = [];
  const status = await main(["import", "readme", FIXTURE], { log: (message) => logs.push(message), error: () => {} });
  assert.equal(status, 0);
  const report = logs.join("\n");
  assert.match(report, /^ {2}Reference\/Orders\.md {2}approximate$/m, "the lost operation lowers the page's fidelity");
  assert.match(report, /^ {2}Reference\/Orders\.md:1:1 {2}import\.operation-missing/m);
  assert.match(report, /^1 manual item, 0 errors\.$/m);
});
