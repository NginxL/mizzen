// acc-030-sphinx-import: the compiled package previews, imports, and builds the checked-in Sphinx fixture offline. It
// compiles `tsconfig.build.json` into a temporary folder, links the dependency and schema folders the built modules
// read, and calls the command and the importer from there as a consumer of the artifact does. The unsupported `raw`
// directive is reported at `index.rst:20:1` and its source stays on the built page instead of being dropped.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as CliImport from "../../src/cli/import.ts";
import type * as SphinxContract from "../../src/import/sphinx/contract.ts";
import type * as SphinxImporter from "../../src/import/sphinx/index.ts";
import type { BuildResult } from "../../src/pipeline/build.ts";
import type * as Pipeline from "../../src/pipeline/build.ts";

const PACKAGE = fileURLToPath(new URL("../../", import.meta.url));
const THEME = fileURLToPath(new URL("../../../lateen", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/sphinx-import/", import.meta.url));
const SOURCE = join(FIXTURE, "source");

let compiled: string;
let cli: typeof CliImport;
let sphinx: typeof SphinxImporter;
let contract: typeof SphinxContract;
let pipeline: typeof Pipeline;

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "sphinx-import-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  cli = (await import(pathToFileURL(join(compiled, "dist", "cli", "import.js")).href)) as typeof CliImport;
  sphinx = (await import(pathToFileURL(join(compiled, "dist", "import", "sphinx", "index.js")).href)) as typeof SphinxImporter;
  contract = (await import(pathToFileURL(join(compiled, "dist", "import", "sphinx", "contract.js")).href)) as typeof SphinxContract;
  pipeline = (await import(pathToFileURL(join(compiled, "dist", "pipeline", "build.js")).href)) as typeof Pipeline;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

/** Captures what the imported command prints. */
function capture() {
  const logs: string[] = [];
  const errors: string[] = [];
  return { logs, errors, io: { log: (message: string) => logs.push(message), error: (message: string) => errors.push(message) } };
}

/** A temporary folder the command may fill. */
function destination(): string {
  return join(mkdtempSync(join(tmpdir(), "sphinx-import-project-")), "project");
}

test("#1681 the installed package names the contract version and reads the fixture", async () => {
  assert.equal(contract.SPHINX_IMPORT_VERSION, 1);
  assert.equal(contract.SPHINX_IMPORT_FORMAT, "mizzen-sphinx-import");
  const outcome = await sphinx.sphinxImporter.import({
    root: SOURCE,
    files: ["conf.py", "guide/advanced.rst", "guide/setup.rst", "images/orbit.svg", "index.rst"],
    read: (path) => readFileSync(join(SOURCE, path), "utf8"),
    bytes: (path) => readFileSync(join(SOURCE, path)),
  });
  assert.equal(outcome.config.contents, "title: Orbit\n");
  assert.deepEqual(
    outcome.diagnostics.map((finding) => [finding.id, finding.pos?.file, finding.pos?.line, finding.pos?.column]),
    [["import.directive-unsupported", "index.rst", 20, 1]],
  );
});

test("#1681 the installed package previews, imports, and builds the multi-page fixture", async () => {
  const preview = capture();
  assert.equal(await cli.runImport("sphinx", SOURCE, preview.io), 0);
  assert.deepEqual(preview.errors, []);
  const report = preview.logs.join("\n");
  assert.match(report, /\(preview; nothing is written\)/u);
  assert.match(report, /^ {2}index\.rst:20:1 {2}import\.directive-unsupported {2}/mu);
  assert.match(report, /^ {2}guide\/setup\.rst -> guide\/setup\.md {2}\/guide\/setup\/$/mu);
  assert.match(report, /^1 manual item, 0 errors\.$/mu);

  const project = destination();
  const out = `${project}-site`;
  const generate = capture();
  assert.equal(await cli.runImport("sphinx", SOURCE, generate.io, project), 0);
  assert.deepEqual(generate.errors, []);
  assert.equal(
    readFileSync(join(project, "_data", "navigation.yml"), "utf8"),
    JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")).navigation,
  );

  const result: BuildResult = await pipeline.build({ root: project, out, themeRoot: THEME, defaultLayout: "doc" });
  assert.deepEqual(result.diagnostics.filter((finding) => finding.severity === "error"), []);
  assert.deepEqual(result.diagnostics.filter((finding) => finding.id === "link.missing-page"), []);

  const index = readFileSync(join(out, "index.html"), "utf8");
  assert.match(index, /class="callout callout-note"/u);
  assert.match(index, /The commands below match Orbit 1\.4\./u);
  assert.match(index, /div class="banner">Orbit 1\.4/u, "the unsupported directive stays visible");
  assert.match(index, /src="images\/orbit\.svg"/u);
  assert.match(index, /href="\/guide\/setup\/"/u);

  const advanced = readFileSync(join(out, "guide", "advanced", "index.html"), "utf8");
  assert.match(advanced, /<figcaption>The Orbit mark with its two moons\.<\/figcaption>/u);
  assert.match(advanced, /src="\.\.\/images\/orbit\.svg"/u);

  const setup = readFileSync(join(out, "guide", "setup", "index.html"), "utf8");
  assert.match(setup, /class="callout callout-warning"/u);
  assert.match(setup, /href="\/guide\/advanced\/"/u, "the :doc: link reaches the imported page");
  assert.match(setup, /npm install orbit/u);
});
