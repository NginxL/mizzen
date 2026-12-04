/**
 * The Sphinx import contract, frozen against the fixture the importer and the installed case read. The fixture is an
 * ordinary Sphinx source under `source/`: `conf.py` names the project and root document, a captioned toctree orders
 * three pages, an image is copied unchanged, and one `raw` directive has no destination equivalent.
 *
 * Nothing here calls the importer. The checked-in `expected.json` is the result it must produce: the mapping of every
 * input file, the generated navigation, the project title, and the positioned diagnostic for the unsupported
 * directive. `test/import-sphinx/migration.test.ts` compares the importer against the same document.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { SPHINX_IMPORT_FORMAT, SPHINX_IMPORT_VERSION } from "../src/import/sphinx/contract.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/sphinx-import/", import.meta.url));
const SOURCE = join(FIXTURE, "source");

interface ExpectedFile {
  readonly source: string;
  readonly kind: "content" | "config" | "asset" | "unsupported";
  readonly destination?: string;
  readonly url?: string;
  readonly reason?: string;
}

interface Expected {
  readonly version: number;
  readonly format: string;
  readonly config: string;
  readonly files: readonly ExpectedFile[];
  readonly navigation: string;
  readonly diagnostics: readonly {
    readonly id: string;
    readonly severity: "error" | "warning";
    readonly message: string;
    readonly pos: { readonly file: string; readonly line: number; readonly column: number; readonly endLine: number; readonly endColumn: number };
  }[];
}

/** The fixture's checked-in expected result. */
const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as Expected;

/** One source file as text. */
function read(path: string): string {
  return readFileSync(join(SOURCE, path), "utf8");
}

/** Every line of one source file, 1-based for comparison with a span. */
function lines(path: string): string[] {
  return read(path).split(/\r?\n/u);
}

test("the fixture names the Sphinx import contract version and format", () => {
  assert.equal(SPHINX_IMPORT_VERSION, 1);
  assert.equal(EXPECTED.version, SPHINX_IMPORT_VERSION);
  assert.equal(EXPECTED.format, SPHINX_IMPORT_FORMAT);
  assert.equal(EXPECTED.config, "title: Orbit\n");
});

test("every expected mapping names a source file and a destination inside the generated project", () => {
  const sources = EXPECTED.files.map((file) => file.source);
  assert.deepEqual(sources, [...sources].sort(), "the mapping is in code-point order");
  assert.equal(new Set(sources).size, sources.length, "every input file has one mapping");
  for (const file of EXPECTED.files) {
    assert.ok(existsSync(join(SOURCE, file.source)), `${file.source} exists`);
    assert.ok(statSync(join(SOURCE, file.source)).isFile(), `${file.source} is a file`);
    assert.ok(!file.source.startsWith("/") && !file.source.split("/").includes(".."), `${file.source} is relative`);
    if (file.kind === "unsupported") {
      assert.equal(file.destination, undefined, `${file.source} has no destination`);
      assert.ok((file.reason ?? "") !== "", `${file.source} says why it has none`);
    } else {
      assert.ok((file.destination ?? "").split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".."));
      if (file.kind === "config") assert.equal(file.url, undefined, "the config has no URL");
      else assert.ok((file.url ?? "").startsWith("/"), `${file.source} has a site-root URL`);
    }
    if (file.kind === "content") assert.match(file.destination ?? "", /\.md$/u);
  }
  assert.deepEqual(
    EXPECTED.files.map((file) => file.source),
    ["conf.py", "guide/advanced.rst", "guide/setup.rst", "images/orbit.svg", "index.rst"],
    "every source file has one mapping, including the image",
  );
});

test("the fixture's toctree names the pages the expected navigation orders", () => {
  assert.deepEqual(parse(EXPECTED.navigation), {
    main: [
      {
        title: "Guide",
        children: [
          { title: "Install Orbit", url: "/guide/setup/" },
          { title: "Advanced setup", url: "/guide/advanced/" },
        ],
      },
    ],
  });
  const root = read("index.rst");
  const toctree = root.indexOf(".. toctree::");
  assert.ok(toctree !== -1, "index.rst declares a toctree");
  const after = root.slice(toctree);
  assert.match(after, /^\s+guide\/setup$/mu);
  assert.match(after, /^\s+guide\/advanced$/mu);
  assert.ok(after.indexOf("guide/setup") < after.indexOf("guide/advanced"), "the toctree order is kept");
});

test("the unsupported directive is reported at its own span and its source stays in the fixture", () => {
  const [finding] = EXPECTED.diagnostics;
  assert.ok(finding, "the fixture declares one diagnostic");
  assert.equal(finding.id, "import.directive-unsupported");
  assert.equal(finding.severity, "warning");
  assert.match(finding.message, /`raw`/u);

  const body = lines(finding.pos.file);
  assert.equal(body[finding.pos.line - 1]?.trim(), ".. raw:: html", "the span starts at the directive");
  assert.equal(body[finding.pos.line - 1]?.slice(0, finding.pos.column - 1).trim(), "", "the span starts at its column");
  assert.equal(body[finding.pos.endLine - 1]?.trim(), '<div class="banner">Orbit 1.4</div>');
  assert.equal(body[finding.pos.endLine - 1]?.length, finding.pos.endColumn, "the span ends at its last character");
  assert.ok(
    finding.pos.line < finding.pos.endLine && finding.pos.column <= finding.pos.endColumn,
    "a multi-line span ends after it starts",
  );
  assert.match(read(finding.pos.file), /^\s+<div class="banner">Orbit 1\.4<\/div>$/mu, "the unsupported source is still checked in");
});

test("the fixture copies one image unchanged and the README records the inventory", () => {
  assert.match(read("images/orbit.svg"), /^<svg\b/u);
  const readme = readFileSync(join(FIXTURE, "README.md"), "utf8");
  assert.match(readme, /^# Sphinx import fixture$/mu);
  assert.match(readme, /https:\/\/www\.sphinx-doc\.org\//u);
  assert.match(read("conf.py"), /^project = "Orbit"$/mu);
  assert.match(read("conf.py"), /^root_doc = "index"$/mu);
});
