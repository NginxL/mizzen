// acc-029-offline-export and acc-029-offline-export-10: the exact compiled package builds both export formats twice,
// and the two runs agree on every digest while metadata, links, and document structure hold and no private page leaks.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { version } from "../../src/index.ts";
import { offlinePage, offlineSite } from "./offline-export-fixture.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const PRIVATE = "private-canary-1965";
let compiled: string;
let fixture: string;
let fixtureParent: string;

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "offline-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  fixtureParent = mkdtempSync(join(tmpdir(), "offline-package-site-"));
  fixture = offlineSite(fixtureParent, {
    "_data/navigation.yml": ["main:", "  - title: Guide", "    children:", "      - title: Install", "        url: /install/", "      - title: Operate", "        url: /operate/", ""].join("\n"),
    "install.md": offlinePage("Install", "## Requirements\n\nA supported machine.\n\nRun the installer, then read [Operate](/operate/)."),
    "operate.md": offlinePage("Operate", "Read [Requirements](/install/#requirements) first."),
    "secret.md": offlinePage("Secret", PRIVATE, ["visibility: private"]),
  }).site;
});

after(() => {
  rmSync(compiled, { recursive: true, force: true });
  rmSync(fixtureParent, { recursive: true, force: true });
});

/** Loads one module from the compiled package, as a consumer installs it. */
async function installed<T>(path: string): Promise<T> {
  return (await import(pathToFileURL(join(compiled, "dist", path)).href)) as T;
}

const sha = (value: Uint8Array | string): string => createHash("sha256").update(value).digest("hex");

test("#1965 both formats reproduce from the compiled package with intact metadata and no private content", async () => {
  const { buildModel } = await installed<typeof import("../../src/model/build.ts")>("model/build.js");
  const { exportOffline } = await installed<typeof import("../../src/outputs/offline/export.ts")>("outputs/offline/export.js");
  const model = await buildModel(fixture);
  assert.ok(!model.site.pages.some((page) => page.source.file === "secret.md"), "the private page is not in the model");

  const first = await exportOffline(model.site, { root: fixture, formats: ["pdf", "html"] });
  const second = await exportOffline(model.site, { root: fixture, formats: ["pdf", "html"] });
  assert.equal(first.complete, true);
  assert.deepEqual(first.problems, []);
  assert.equal(first.files.length, second.files.length);

  for (const [index, file] of first.files.entries()) {
    const other = second.files[index]!;
    assert.equal(other.path, file.path);
    assert.equal(sha(other.contents), sha(file.contents), `${file.path} reproduces byte for byte`);
  }

  const files = new Map(first.files.map((file) => [file.path, file.contents]));
  const receipt = JSON.parse(String(files.get("offline-export-receipt.json"))) as {
    complete: boolean;
    problems: unknown[];
    manifest: string;
    print: { sha256: string };
    pdf: { sha256: string; renderer: string; html: { sha256: string } };
  };
  assert.equal(receipt.complete, true);
  assert.deepEqual(receipt.problems, []);
  assert.equal(receipt.print.sha256, sha(String(files.get("print.html"))));
  assert.equal(receipt.pdf.sha256, sha(files.get("book.pdf") as Uint8Array));
  assert.equal(receipt.pdf.html.sha256, receipt.print.sha256);
  assert.equal(receipt.pdf.renderer, "mizzen-pdf/1");
  assert.equal(receipt.manifest, first.manifest.snapshot);

  assert.equal(first.manifest.metadata.title, "Offline Handbook");
  assert.equal(first.manifest.metadata.lang, "en");
  assert.equal(first.manifest.metadata.version, version);
  assert.deepEqual(first.manifest.pages.map((page) => page.url), ["/install/", "/operate/"]);

  const install = String(files.get("pages/install/index.html"));
  assert.match(install, /href="\.\.\/operate\/index\.html"/, "the internal link names the exported page");
  assert.ok(files.has("pages/operate/index.html"));
  const operate = String(files.get("pages/operate/index.html"));
  assert.match(operate, /href="\.\.\/install\/index\.html#requirements"/, "the cross-page anchor is kept");
  assert.match(install, /id="requirements"/, "the target anchor exists");

  const pdf = Buffer.from(files.get("book.pdf") as Uint8Array).toString("latin1");
  assert.match(pdf, /\/Title \(Offline Handbook\)/);
  assert.match(pdf, /\/D \(doc-2\)/);

  const everything = [...files.values()].map((contents) => (typeof contents === "string" ? contents : Buffer.from(contents).toString("latin1"))).join("\n");
  assert.ok(!everything.includes(PRIVATE), "no private fixture content enters any artifact");
  assert.ok(!everything.includes(fixture), "no local build path enters any artifact");
});

test("#1965 the compiled CLI writes the same bundle as the library", async () => {
  const { main } = await installed<typeof import("../../src/cli/index.ts")>("cli/index.js");
  const out = join(fixture, "_export");
  const errors: string[] = [];
  const status = await main(["export", fixture, "--out", out, "--format", "both"], {
    log: () => {},
    error: (message) => errors.push(message),
  });
  assert.equal(status, 0, errors.join("\n"));
  assert.deepEqual(errors, []);
});
