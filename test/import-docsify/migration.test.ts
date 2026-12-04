import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runImport, type ImportIo } from "../../src/cli/import.ts";
import { accuracyReport } from "../../src/import/accuracy.ts";
import { coverageReport } from "../../src/import/coverage.ts";
import { docsifyImporter } from "../../src/import/docsify/index.ts";
import { generateProject } from "../../src/import/generate.ts";
import { inventoryOf } from "../../src/import/inventory.ts";
import { rewriteLinks } from "../../src/import/links.ts";
import { buildMappings } from "../../src/import/mapping.ts";
import { readImportSource } from "../../src/import/source.ts";
import { build } from "../../src/pipeline/build.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/docsify-import/", import.meta.url));
const SOURCE = join(FIXTURE, "source");
const THEME = fileURLToPath(new URL("../../../lateen", import.meta.url));
const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly config: string;
  readonly files: readonly unknown[];
  readonly diagnostics: readonly unknown[];
};

/** Runs the shared import stages over one source folder. */
async function pipeline(root = SOURCE) {
  const source = readImportSource(root);
  const outcome = await docsifyImporter.import(source);
  const { files } = inventoryOf(source.files, outcome.files);
  const { mappings, diagnostics } = buildMappings(
    files,
    outcome.pages,
    outcome.assets,
    outcome.config,
    outcome.urls,
    outcome.base,
  );
  const links = rewriteLinks(outcome.pages, mappings, {
    ...(outcome.base === undefined ? {} : { base: outcome.base }),
  });
  const found = [...outcome.diagnostics, ...diagnostics, ...links.diagnostics];
  return {
    source,
    outcome,
    files,
    mappings,
    diagnostics: found,
    accuracy: accuracyReport(links.pages, mappings, found),
    coverage: coverageReport(links.pages, mappings, links.counts),
    links,
  };
}

/** A temporary source tree holding `files`. */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "import-docsify-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function capture(): { logs: string[]; errors: string[]; io: ImportIo } {
  const logs: string[] = [];
  const errors: string[] = [];
  return { logs, errors, io: { log: (message) => logs.push(message), error: (message) => errors.push(message) } };
}

test("the fixture maps, writes its config, and reports exactly as the checked-in result", async () => {
  const result = await pipeline();
  assert.equal(result.outcome.config.contents, EXPECTED.config);
  assert.deepEqual(result.mappings, EXPECTED.files);
  assert.deepEqual(result.diagnostics, EXPECTED.diagnostics);
  assert.deepEqual(
    result.mappings.filter((mapping) => mapping.url !== undefined).map((mapping) => [mapping.source, mapping.url]),
    [
      ["README.md", "/"],
      ["_media/orbit.svg", "/assets/media/orbit.svg"],
      ["guide/README.md", "/guide/"],
      ["guide/advanced.md", "/guide/advanced/"],
      ["guide/install.md", "/guide/install/"],
    ],
  );
});

test("the fixture is approximate where a person must act and full everywhere else", async () => {
  const result = await pipeline();
  const status = (source: string) => result.accuracy.files.find((file) => file.source === source)?.status;
  assert.equal(status("README.md"), "approximate");
  assert.equal(status("guide/install.md"), "approximate");
  assert.equal(status("guide/advanced.md"), "full");
  assert.equal(status("guide/README.md"), "full");
  assert.equal(status("_sidebar.md"), "approximate");
  assert.equal(status("_navbar.md"), "manual");
  assert.equal(status("guide/_sidebar.md"), "manual");
  assert.equal(status("legacy.html"), "manual");
  assert.equal(status("_media/orbit.svg"), "full");
  assert.equal(result.coverage.totals.after.assets, 1);
  assert.equal(result.links.diagnostics.length, 0);
});

test("the sidebar becomes the generated navigation, the cover joins the home page, and an alias becomes a redirect", async () => {
  const result = await pipeline();
  assert.match(result.outcome.config.contents, /^title: Orbit Handbook$/mu);
  assert.match(result.outcome.config.contents, /^ {2}\/start: \/guide\/install\/$/mu);
  const navigation = result.outcome.navigation?.contents ?? "";
  assert.match(navigation, /^docs:$/mu);
  assert.match(navigation, /^ {2}- title: Guide$/mu);
  assert.match(navigation, /^ {6}- title: Install the kit$/mu);
  assert.match(navigation, /^ {6} {2}url: \/guide\/install\/$/mu);
  const home = result.links.pages.find((page) => page.source === "README.md");
  assert.match(home?.contents ?? "", /Orbit keeps a small crew in sync\./u);
  assert.match(home?.contents ?? "", /\[Get started\]\(\/guide\/install\/\)/u);
  assert.match(home?.contents ?? "", /\[Hash route\]\(\/guide\/install\/\)/u);
});

test("a route the import has no page for is left as written and reported at its line", async () => {
  const result = await pipeline();
  const index = result.links.pages.find((page) => page.source === "README.md");
  assert.match(index?.contents ?? "", /#\/guide\/missing/u);
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.id === "docsify.route").map((diagnostic) => diagnostic.pos?.line),
    [9],
  );
});

test("two imports of the fixture write byte-identical projects", async () => {
  const parent = mkdtempSync(join(tmpdir(), "import-docsify-determinism-"));
  try {
    const written: string[][] = [];
    for (const name of ["one", "two"]) {
      const destination = join(parent, name);
      mkdirSync(destination, { recursive: true });
      const source = readImportSource(SOURCE);
      const outcome = await docsifyImporter.import(source);
      const { files } = inventoryOf(source.files, outcome.files);
      const { mappings } = buildMappings(files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
      const links = rewriteLinks(outcome.pages, mappings, {
        ...(outcome.base === undefined ? {} : { base: outcome.base }),
      });
      const generated = generateProject({
        source,
        destination,
        mappings,
        pages: links.pages,
        assets: outcome.assets,
        config: outcome.config,
        ...(outcome.navigation === undefined ? {} : { navigation: outcome.navigation }),
      });
      assert.deepEqual(generated.diagnostics, []);
      written.push(generated.files.map((path) => `${path}\n${readFileSync(join(destination, path), "utf8")}`));
    }
    assert.deepEqual(written[0], written[1]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("the command previews the fixture and writes a project that builds every Docsify route", async () => {
  const parent = mkdtempSync(join(tmpdir(), "import-docsify-build-"));
  try {
    const preview = capture();
    assert.equal(await runImport("docsify", SOURCE, preview.io), 0);
    assert.deepEqual(preview.errors, []);
    const report = preview.logs.join("\n");
    assert.match(report, /^docsify import of .* \(preview; nothing is written\)$/mu);
    assert.match(report, /^ {2}index\.html -> mizzen\.yml {2}\(merged into mizzen\.yml\)$/mu);
    assert.match(report, /^11 files: 4 content, 1 config, 1 asset, 5 unsupported\.$/mu);

    const out = join(parent, "project");
    const site = join(parent, "site");
    const generate = capture();
    assert.equal(await runImport("docsify", SOURCE, generate.io, out), 0);
    assert.deepEqual(generate.errors, []);
    for (const path of ["index.md", "guide/index.md", "guide/install.md", "assets/media/orbit.svg", "_data/navigation.yml", "mizzen.yml"]) {
      assert.ok(existsSync(join(out, path)), path);
    }

    const result = await build({ root: out, out: site, themeRoot: THEME, defaultLayout: "doc" });
    assert.deepEqual(result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"), []);
    assert.deepEqual(result.diagnostics.filter((diagnostic) => diagnostic.id === "link.missing-page"), []);
    for (const path of ["index.html", "guide/index.html", "guide/install/index.html", "assets/media/orbit.svg"]) {
      assert.ok(existsSync(join(site, path)), path);
    }
    assert.match(readFileSync(join(site, "index.html"), "utf8"), /href="\/guide\/install\/"/u);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a source without index.html is reported instead of guessed", async () => {
  const root = tree({ "README.md": "# Home\n" });
  try {
    const errors = capture();
    assert.equal(await runImport("docsify", root, errors.io), 1);
    assert.match(errors.logs.join("\n"), /docsify\.config-missing/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
