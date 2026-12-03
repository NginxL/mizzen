/**
 * Shared setup for the interactive example tests: a tiny site, a theme that prints the page's renderer payload, and
 * the `triangle` fixture copied beside the page. Each test writes only the part it checks.
 */
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BuildResult } from "../src/pipeline/build.ts";
import { build } from "../src/pipeline/build.ts";
import type { InteractiveExample } from "../src/contracts/index.ts";
import { interactiveLockEntry, parseExampleDeclaration, writeInteractiveLock } from "../src/examples/interactive.ts";
import { parseFrontMatter } from "../src/content/frontmatter.ts";

/** The fixture folder, copied into every test site. */
export const FIXTURE = new URL("./fixtures/interactive-examples/triangle/", import.meta.url).pathname;

/** A complete declaration for the fixture, without a provider opt-in. */
export const TRIANGLE_YAML = [
  "example:",
  "  version: 1",
  "  name: triangle",
  "  dir: _examples/triangle",
  "  entry: src/main.ts",
  "  language: typescript",
  "  files:",
  "    - src/main.ts",
  "    - index.html",
  "  dependencies:",
  "    three: 0.170.0",
  "  runtime: node@24.0.0",
  "  fallback: A triangle drawn on a canvas.",
  "  runner:",
  "    command: /bin/sh",
  "    args: [\"-c\", \"printf 'triangle\\\\n'\"]",
  "    profile:",
  "      version: 1",
  "      filesystem:",
  "        read: [\"**\"]",
  "        write: [\"out/**\"]",
  "      network:",
  "        allow: []",
  "      env: []",
  "      limits:",
  "        cpuMs: 5000",
  "        memoryMb: 256",
  "        diskMb: 16",
  "        processes: 8",
  "        deadlineMs: 5000",
  "        outputBytes: 8192",
].join("\n");

/** What a test site holds. */
export interface ExampleSite {
  readonly parent: string;
  readonly root: string;
  readonly themeRoot: string;
  readonly out: string;
  readonly source: string;
  readonly settings: Parameters<typeof build>[0];
  readonly run: () => Promise<BuildResult>;
  readonly html: () => Promise<string>;
  readonly example: () => Promise<InteractiveExample | null>;
}

/** Writes a site with one example page and returns its paths and a build function. */
export async function exampleSite(
  t: { after: (fn: () => Promise<void>) => void },
  options: {
    readonly declaration?: string;
    readonly body?: string;
    readonly files?: Readonly<Record<string, string>>;
    /** Write the lock the explicit step would write; default `true`. */
    readonly lock?: boolean;
  } = {},
): Promise<ExampleSite> {
  const parent = await mkdtemp(join(tmpdir(), "interactive-example-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, "site");
  const themeRoot = join(parent, "theme");
  const out = join(parent, "out");
  await mkdir(root);
  await cp(FIXTURE, join(root, "_examples/triangle"), { recursive: true });
  await mkdir(join(themeRoot, "layouts"), { recursive: true });
  await mkdir(join(themeRoot, "src"));
  await writeFile(join(themeRoot, "src", "index.ts"), 'export const theme = { name: "interactive", folders: ["layouts"] };');
  await writeFile(join(themeRoot, "layouts", "doc.ts"), `
    const payload = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\\\u003c");
    export default ({ page }) =>
      '<html><head></head><body>' + page.html +
      '<script type="application/json" id="example">' + payload(page.example ?? null) + '</script></body></html>';
  `);
  await writeFile(join(root, "mizzen.yml"), ["title: Examples", "search: false", "examples:", "  pinned: false"].join("\n"));
  const declaration = options.declaration ?? TRIANGLE_YAML;
  const body = options.body ?? "# Triangle\n\nAn example.\n";
  const source = join(root, "index.md");
  await writeFile(source, `---\n${declaration}\n---\n\n${body}`);
  for (const [path, contents] of Object.entries(options.files ?? {})) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), contents);
  }
  if (options.lock !== false) {
    const text = await readFile(source, "utf8");
    const frontMatter = parseFrontMatter(text, "index.md");
    const parsed = await parseExampleDeclaration({
      raw: frontMatter.data.example,
      file: "index.md",
      text,
      sourceDir: root,
      pos: { file: "index.md", line: 2, column: 1, endLine: 2, endColumn: 9 },
    });
    if (parsed.declaration !== undefined && parsed.files !== undefined) {
      await writeInteractiveLock(root, {
        version: 1,
        examples: { [parsed.declaration.name]: interactiveLockEntry(parsed.declaration, parsed.files) },
      });
    }
  }
  const settings = { root, themeRoot, out, defaultLayout: "doc" };
  const run = () => build(settings);
  const readHtml = () => readFile(join(out, "index.html"), "utf8");
  const readExample = async (): Promise<InteractiveExample | null> => {
    const html = await readHtml();
    const match = /<script type="application\/json" id="example">([\s\S]*?)<\/script>/.exec(html);
    assert.ok(match, "the theme prints the page's example payload");
    return JSON.parse(match[1]!) as InteractiveExample | null;
  };
  return { parent, root, themeRoot, out, source, settings, run, html: readHtml, example: readExample };
}
