import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { accuracyReport } from "../src/import/accuracy.ts";
import { buildMappings } from "../src/import/mapping.ts";
import { parseCatalog, readthedocsImporter } from "../src/import/readthedocs/index.ts";
import { readImportSource } from "../src/import/source.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/readthedocs-import/", import.meta.url));

interface Expected {
  readonly languages: readonly unknown[];
  readonly diagnostics: readonly { readonly id: string; readonly line: number }[];
  readonly unsupported: readonly { readonly path: string; readonly reason: string }[];
  readonly pages: Readonly<Record<string, { readonly destination: string; readonly contents: string; readonly blocks?: readonly unknown[] }>>;
}

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** A temporary source tree holding `files`. */
function tree(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "import-readthedocs-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test("the fixture imports its pages, asset, and two translated languages", async () => {
  const expected = fixture<Expected>("expected.json");
  const outcome = await readthedocsImporter.import(readImportSource(join(DIR, "source")));
  assert.deepEqual(parse(outcome.config.contents).languages, expected.languages);
  assert.deepEqual(
    outcome.diagnostics.map((finding) => [finding.id, finding.pos?.line]),
    expected.diagnostics.map((finding) => [finding.id, finding.line]),
  );
  assert.deepEqual(
    outcome.files.filter((file) => file.kind === "unsupported").map((file) => [file.path, file.reason]),
    expected.unsupported.map((file) => [file.path, file.reason]),
  );
  assert.deepEqual(
    Object.fromEntries(
      outcome.pages.map((page) => [
        page.source,
        { destination: page.destination, contents: page.contents, ...(page.blocks === undefined ? {} : { blocks: page.blocks }) },
      ]),
    ),
    expected.pages,
  );
  assert.deepEqual(outcome.assets.map((asset) => [asset.source, asset.destination]), [["docs/assets/logo.png", "assets/logo.png"]]);
  assert.equal(outcome.urls, undefined);
});

test("the same source imports the same bytes in two runs", async () => {
  const source = readImportSource(join(DIR, "source"));
  assert.deepEqual(await readthedocsImporter.import(source), await readthedocsImporter.import(source));
});

test("the accuracy report lists each unsupported hosting setting at its config line", async () => {
  const source = readImportSource(join(DIR, "source"));
  const outcome = await readthedocsImporter.import(source);
  const { mappings } = buildMappings(outcome.files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const accuracy = accuracyReport(outcome.pages, mappings, outcome.diagnostics);
  const config = accuracy.files.find((file) => file.source === ".readthedocs.yaml");
  assert.equal(config?.status, "approximate");
  assert.deepEqual(
    config?.blocks.map((block) => [block.line, block.status]),
    [
      [3, "approximate"],
      [12, "approximate"],
      [15, "approximate"],
    ],
  );
});

test("a source with no Read the Docs configuration is an error", async () => {
  const outcome = await readthedocsImporter.import(readImportSource(tree({ "index.md": "# Home\n" })));
  assert.deepEqual(outcome.diagnostics.map((finding) => [finding.id, finding.severity]), [["readthedocs.config-missing", "error"]]);
  assert.equal(outcome.config.source, undefined);
  assert.match(outcome.config.contents, /^title: /);
});

test("an invalid configuration imports no page and keeps the parser's diagnostic", async () => {
  const outcome = await readthedocsImporter.import(readImportSource(tree({ ".readthedocs.yaml": "version: 1\n", "docs/index.md": "# Home\n" })));
  assert.deepEqual(outcome.pages, []);
  assert.deepEqual(outcome.diagnostics.map((finding) => finding.id), ["readthedocs.version"]);
  assert.equal(outcome.config.source, undefined);
});

test("a docs folder the source does not hold is an error", async () => {
  const root = tree({ ".readthedocs.yaml": "version: 2\nsphinx:\n  configuration: docs/conf.py\n", "pages/index.md": "# Home\n" });
  const outcome = await readthedocsImporter.import(readImportSource(root));
  assert.deepEqual(
    outcome.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.line]),
    [["readthedocs.docs-root", "error", 3]],
  );
});

test("the html builder maps pages to .html URLs and appends front matter keys", async () => {
  const root = tree({
    ".readthedocs.yaml": "version: 2\nsphinx:\n  configuration: conf.py\n  builder: html\n",
    "index.md": "---\ntitle: Home\n---\n# Home\n\nHello.\n",
    "locale/fa/LC_MESSAGES/index.po": 'msgid ""\nmsgstr ""\n"Language: fa\\n"\n\nmsgid "Hello."\nmsgstr "سلام."\n',
  });
  const outcome = await readthedocsImporter.import(readImportSource(root));
  assert.equal(outcome.urls, "files");
  assert.equal(
    outcome.pages.find((page) => page.source === "locale/fa/LC_MESSAGES/index.po")?.contents,
    '---\ntitle: Home\nlang: "fa"\ntranslation_key: "index.md"\n---\n# Home\n\nسلام.\n',
  );
});

test("a catalog names its language only when its path and page are readable", async () => {
  const root = tree({
    ".readthedocs.yaml": "version: 2\nsphinx:\n  configuration: conf.py\n",
    "index.md": "# Home\n",
    "locale/xx_YY/LC_MESSAGES/index.po": 'msgid "# Home"\nmsgstr "# Startseite"\n',
    "locale/fa/LC_MESSAGES/missing.po": 'msgid "# Home"\nmsgstr "# خانه"\n',
    "locale/fa/messages.po": 'msgid "# Home"\nmsgstr "# خانه"\n',
  });
  const outcome = await readthedocsImporter.import(readImportSource(root));
  assert.deepEqual(
    outcome.files.filter((file) => file.kind === "unsupported").map((file) => [file.path, file.reason]),
    [
      ["locale/fa/LC_MESSAGES/missing.po", "no Markdown page at `missing.md` for this catalog"],
      ["locale/fa/messages.po", "not a gettext catalog under locale/<code>/LC_MESSAGES"],
      ["locale/xx_YY/LC_MESSAGES/index.po", "not a gettext catalog under locale/<code>/LC_MESSAGES"],
    ],
  );
  assert.deepEqual(parse(outcome.config.contents).languages, undefined);
});

test("parseCatalog decodes tab and quote escapes and ignores an entry without msgstr", () => {
  const messages = parseCatalog('msgid "A\\tB \\"quoted\\""\nmsgstr "A\\tB \\"نقل\\""\n\nmsgid "No translation"\n');
  assert.deepEqual(messages, [{ msgid: 'A\tB "quoted"', msgstr: 'A\tB "نقل"', line: 1, msgstrLine: 2 }]);
});

test("parseCatalog reads multiline strings and skips the header and obsolete entries", () => {
  const messages = parseCatalog(
    [
      'msgid ""',
      'msgstr ""',
      '"Language: fa\\n"',
      "",
      "msgctxt \"menu\"",
      'msgid ""',
      '"One "',
      '"line."',
      'msgstr ""',
      '"یک "',
      '"خط."',
      "",
      '#~ msgid "Old"',
      '#~ msgstr "قدیمی"',
      "",
    ].join("\n"),
  );
  assert.deepEqual(messages, [{ msgid: "One line.", msgstr: "یک خط.", line: 6, msgstrLine: 9 }]);
});
