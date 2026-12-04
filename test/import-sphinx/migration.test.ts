import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { runImport, type ImportIo } from "../../src/cli/import.ts";
import { accuracyReport } from "../../src/import/accuracy.ts";
import { coverageReport } from "../../src/import/coverage.ts";
import { generateProject } from "../../src/import/generate.ts";
import { inventoryOf } from "../../src/import/inventory.ts";
import { rewriteLinks } from "../../src/import/links.ts";
import { buildMappings } from "../../src/import/mapping.ts";
import { readImportSource } from "../../src/import/source.ts";
import { sphinxImporter } from "../../src/import/sphinx/index.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/sphinx-import/", import.meta.url));
const SOURCE = join(FIXTURE, "source");
const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly config: string;
  readonly files: readonly unknown[];
  readonly navigation: string;
  readonly diagnostics: readonly unknown[];
};

/** Runs the shared import stages over one source folder. */
async function pipeline(root = SOURCE) {
  const source = readImportSource(root);
  const outcome = await sphinxImporter.import(source);
  const { files } = inventoryOf(source.files, outcome.files);
  const { mappings, diagnostics } = buildMappings(files, outcome.pages, outcome.assets, outcome.config);
  const links = rewriteLinks(outcome.pages, mappings);
  const found = [...outcome.diagnostics, ...diagnostics, ...links.diagnostics];
  return {
    source,
    outcome,
    mappings,
    diagnostics: found,
    accuracy: accuracyReport(links.pages, mappings, found),
    coverage: coverageReport(links.pages, mappings, links.counts),
    links,
  };
}

/** A temporary source tree holding `files`. */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "import-sphinx-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** A temporary empty folder inside `root`. */
function folder(root: string, name: string): string {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  return path;
}

function capture(): { logs: string[]; errors: string[]; io: ImportIo } {
  const logs: string[] = [];
  const errors: string[] = [];
  return { logs, errors, io: { log: (message) => logs.push(message), error: (message) => errors.push(message) } };
}

test("the fixture maps, titles, navigates, and reports exactly as the checked-in result", async () => {
  const result = await pipeline();
  assert.equal(result.outcome.config.contents, EXPECTED.config);
  assert.equal(result.outcome.navigation?.contents, EXPECTED.navigation);
  assert.deepEqual(result.mappings, EXPECTED.files);
  assert.deepEqual(result.diagnostics, EXPECTED.diagnostics);
  assert.equal(result.outcome.assets.length, 1);
  assert.deepEqual(result.outcome.assets[0], { source: "images/orbit.svg", destination: "images/orbit.svg" });
});

test("the fixture is approximate at the unsupported directive and full everywhere else", async () => {
  const result = await pipeline();
  assert.deepEqual(result.accuracy.counts, {
    files: { full: 4, approximate: 1, manual: 0 },
    blocks: { full: 8, approximate: 1, manual: 0 },
  });
  const index = result.accuracy.files.find((file) => file.source === "index.rst");
  assert.equal(index?.status, "approximate");
  assert.deepEqual(
    index?.blocks.filter((block) => block.status !== "full").map((block) => [block.line, block.status]),
    [[20, "approximate"]],
  );
  assert.deepEqual(result.coverage.totals, {
    before: { blocks: 6, links: 0, assets: 1, unsupported: 0 },
    after: { blocks: 6, links: 0, assets: 1, unsupported: 0 },
  });
});

test("two imports of the fixture write byte-identical projects", async () => {
  const parent = mkdtempSync(join(tmpdir(), "import-sphinx-determinism-"));
  try {
    const first = await pipeline();
    const second = await pipeline();
    assert.deepEqual(first.outcome, second.outcome);

    const written: string[][] = [];
    for (const name of ["one", "two"]) {
      const destination = folder(parent, name);
      const source = readImportSource(SOURCE);
      const outcome = await sphinxImporter.import(source);
      const { files } = inventoryOf(source.files, outcome.files);
      const { mappings } = buildMappings(files, outcome.pages, outcome.assets, outcome.config);
      const links = rewriteLinks(outcome.pages, mappings);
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
      written.push(
        generated.files.map((path) => `${path}\n${readFileSync(join(destination, path), "utf8")}`),
      );
    }
    assert.deepEqual(written[0], written[1]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("the command previews the span and writes a project that builds its navigation", async () => {
  const parent = mkdtempSync(join(tmpdir(), "import-sphinx-cli-"));
  try {
    const preview = capture();
    assert.equal(await runImport("sphinx", SOURCE, preview.io), 0);
    assert.deepEqual(preview.errors, []);
    const report = preview.logs.join("\n");
    assert.match(report, /^sphinx import of .* \(preview; nothing is written\)$/mu);
    assert.match(report, /^ {2}index\.rst:20:1 {2}import\.directive-unsupported {2}/mu);
    assert.match(report, /^ {2}index\.rst -> index\.md {2}\/$/mu);
    assert.match(report, /^5 files: 3 content, 1 config, 1 asset, 0 unsupported\.$/mu);
    assert.match(report, /^1 manual item, 0 errors\.$/mu);

    const out = folder(parent, "project");
    const generate = capture();
    assert.equal(await runImport("sphinx", SOURCE, generate.io, out), 0);
    const written = [
      ".mizzen-import.json",
      "_data/navigation.yml",
      "guide/advanced.md",
      "guide/setup.md",
      "images/orbit.svg",
      "index.md",
      "mizzen.yml",
    ];
    for (const path of written) assert.ok(readFileSync(join(out, path)), path);
    assert.equal(readFileSync(join(out, "_data/navigation.yml"), "utf8"), EXPECTED.navigation);
    assert.match(readFileSync(join(out, "index.md"), "utf8"), /^```rst\n\.\. raw:: html$/mu);
    assert.match(readFileSync(join(out, "mizzen.yml"), "utf8"), /^title: Orbit$/mu);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a folder without conf.py is an error, not a guess", async () => {
  const root = tree({ "index.rst": "Home\n====\n" });
  try {
    const result = await pipeline(root);
    assert.deepEqual(
      result.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.line]),
      [["import.config-invalid", "error", 1]],
    );
    assert.equal(result.outcome.config.contents, "title: Sphinx site\n");
    const run = capture();
    assert.equal(await runImport("sphinx", root, run.io), 1);
    assert.match(run.logs.join("\n"), /conf\.py:1:1 {2}import\.config-invalid/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the title is read literally, quoted when YAML would misread it, and falls back when absent", async () => {
  const quoted = tree({ "conf.py": 'project = "Orbit: docs"\nroot_doc = "index"\n', "index.rst": "Home\n====\n" });
  const fallback = tree({ "conf.py": 'author = "Someone"\n', "index.rst": "Home\n====\n" });
  try {
    assert.equal((await pipeline(quoted)).outcome.config.contents, 'title: "Orbit: docs"\n');
    assert.equal((await pipeline(fallback)).outcome.config.contents, "title: Sphinx site\n");
  } finally {
    rmSync(quoted, { recursive: true, force: true });
    rmSync(fallback, { recursive: true, force: true });
  }
});

test("the legacy master_doc names the root, and a missing root is reported where it is written", async () => {
  const legacy = tree({
    "conf.py": 'project = "Legacy"\nmaster_doc = "start"\n',
    "start.rst": "Start\n=====\n\n.. toctree::\n\n   child\n",
    "child.rst": "Child\n=====\n",
  });
  const missing = tree({ "conf.py": 'project = "Gone"\nroot_doc = "nope"\n', "index.rst": "Home\n====\n" });
  try {
    const found = await pipeline(legacy);
    assert.deepEqual(parse(found.outcome.navigation?.contents ?? ""), {
      main: [{ title: "Child", url: "/child/" }],
    });
    assert.deepEqual(found.diagnostics, []);

    const gone = await pipeline(missing);
    assert.deepEqual(
      gone.diagnostics.map((finding) => [finding.id, finding.pos?.file, finding.pos?.line]),
      [["import.master-doc", "conf.py", 2]],
    );
    assert.equal(gone.outcome.navigation, undefined);
  } finally {
    rmSync(legacy, { recursive: true, force: true });
    rmSync(missing, { recursive: true, force: true });
  }
});

test("the build folder and Markdown are reported, and every other file is copied", async () => {
  const root = tree({
    "conf.py": 'project = "Files"\n',
    "index.rst": "Home\n====\n",
    "notes.md": "# Notes\n",
    "_build/html/index.html": "<html></html>\n",
    "data/blob.bin": "blob\n",
    "images/x.png": "png\n",
  });
  try {
    const result = await pipeline(root);
    assert.deepEqual(
      result.outcome.files.map((file) => [file.path, file.kind, file.reason]),
      [
        ["_build/html/index.html", "unsupported", "inside _build, which the Sphinx build writes"],
        ["conf.py", "config", undefined],
        ["data/blob.bin", "asset", undefined],
        ["images/x.png", "asset", undefined],
        ["index.rst", "content", undefined],
        ["notes.md", "unsupported", "Sphinx reads reStructuredText; Markdown needs MyST, which this import does not read"],
      ],
    );
    assert.deepEqual(
      result.mappings.filter((mapping) => mapping.destination !== undefined).map((mapping) => [mapping.source, mapping.destination]),
      [
        ["conf.py", "mizzen.yml"],
        ["data/blob.bin", "data/blob.bin"],
        ["images/x.png", "images/x.png"],
        ["index.rst", "index.md"],
      ],
    );

    const bare = tree({ "conf.py": 'project = "Bare"\n', "_build": "output\n" });
    try {
      assert.deepEqual(
        (await pipeline(bare)).outcome.files.map((file) => [file.path, file.kind, file.reason]),
        [
          ["_build", "unsupported", "inside _build, which the Sphinx build writes"],
          ["conf.py", "config", undefined],
        ],
      );
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a nested toctree becomes children, and a cycle or a repeated page is listed once", async () => {
  const root = tree({
    "conf.py": 'project = "Nested"\n',
    "index.rst": "Home\n====\n\n.. toctree::\n\n   a\n   b\n   a\n",
    "a.rst": "A\n===\n\n.. toctree::\n\n   c\n   b\n",
    "b.rst": "B\n===\n\n.. toctree::\n\n   a\n   d\n",
    "c.rst": "C\n===\n",
    "d.rst": "D\n===\n",
  });
  try {
    const result = await pipeline(root);
    assert.deepEqual(parse(result.outcome.navigation?.contents ?? ""), {
      main: [
        {
          title: "A",
          children: [
            { title: "C", url: "/c/" },
            { title: "B", children: [{ title: "D", url: "/d/" }] },
          ],
        },
      ],
    });
    assert.deepEqual(result.diagnostics, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
