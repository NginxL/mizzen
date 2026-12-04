// acc-029-external-importers-8: a recognized source restriction becomes audience metadata, and an unknown permission never makes content public
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli/index.ts";
import { buildModel } from "../../src/model/build.ts";

const FIXTURE = fileURLToPath(new URL("../../fixtures/external-importers/notion", import.meta.url));

test("source permissions become conservative visibility, and an unknown permission stays private", async () => {
  const parent = mkdtempSync(join(tmpdir(), "external-importers-8-"));
  try {
    const out = join(parent, "site");
    const logs: string[] = [];
    const status = await main(["import", "notion", FIXTURE, "--out", out], { log: (message) => logs.push(message), error: () => {} });
    assert.equal(status, 0);

    assert.match(readFileSync(join(out, "guide/intro.md"), "utf8"), /visibility: "public"/);
    assert.match(readFileSync(join(out, "guide/setup.md"), "utf8"), /visibility: \["staff"\]/);
    assert.match(readFileSync(join(out, "private.md"), "utf8"), /visibility: "private"/, "an unknown permission is not public");
    assert.match(logs.join("\n"), /import\.visibility-unknown/);
    assert.match(logs.join("\n"), /Private\.md/);

    const publicModel = await buildModel(out, { audience: [] });
    const publicUrls = publicModel.site.pages.filter((page) => page.kind === "doc").map((page) => page.url);
    assert.deepEqual(publicUrls, ["/guide/intro/"], "only the public page is visible without an audience");

    const staffModel = await buildModel(out, { audience: ["staff"] });
    const staffUrls = staffModel.site.pages.filter((page) => page.kind === "doc").map((page) => page.url);
    assert.deepEqual(staffUrls, ["/guide/intro/", "/guide/setup/"], "the staff page is visible to staff, and the unknown page is still not");
    assert.equal(staffUrls.includes("/private/"), false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
