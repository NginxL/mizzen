import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli/index.ts";
import { astroImporter } from "../src/import/astro/index.ts";
import { readImportSource } from "../src/import/source.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/astro-collections-import/", import.meta.url));

interface Expected {
  readonly diagnostics: readonly { readonly id: string; readonly severity: string; readonly file: string; readonly line: number; readonly message: string }[];
  readonly pages: Readonly<Record<string, { readonly destination: string; readonly contents: string }>>;
  readonly assets: readonly (readonly [string, string])[];
  readonly unsupported: readonly (readonly [string, string])[];
  readonly config: string;
  readonly outputs: Readonly<Record<string, string>>;
}

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

function capture() {
  const logs: string[] = [];
  const errors: string[] = [];
  return {
    logs,
    errors,
    io: {
      log: (message: string) => logs.push(message),
      error: (message: string) => errors.push(message),
    },
  };
}

test("astroImporter maps pages, drafts, assets, merged data files, config, and diagnostics", async () => {
  const expected = fixture<Expected>("expected.json");
  const source = readImportSource(join(DIR, "source"));
  const outcome = await astroImporter.import(source);

  assert.deepEqual(
    Object.fromEntries(outcome.pages.map((page) => [page.source, { destination: page.destination, contents: page.contents }])),
    expected.pages,
  );
  assert.deepEqual(
    outcome.assets.map((asset) => [asset.source, asset.destination]),
    expected.assets,
  );
  assert.deepEqual(
    outcome.files.filter((file) => file.kind === "unsupported").map((file) => [file.path, file.reason]),
    expected.unsupported,
  );
  assert.equal(outcome.config.contents, expected.config);
  assert.deepEqual(
    Object.fromEntries((outcome.outputs ?? []).map((output) => [output.destination, output.contents])),
    expected.outputs,
  );
  assert.deepEqual(
    outcome.diagnostics.map((d) => ({
      id: d.id,
      severity: d.severity,
      file: d.pos?.file,
      line: d.pos?.line,
      message: d.message,
    })),
    expected.diagnostics,
  );
});

test("astroImporter is deterministic across repeated runs", async () => {
  const source = readImportSource(join(DIR, "source"));
  assert.deepEqual(await astroImporter.import(source), await astroImporter.import(source));
});

test("astroImporter warns on .mdx pages and converts draft: true to published: false", async () => {
  const root = mkdtempSync(join(tmpdir(), "import-astro-mdx-"));
  try {
    mkdirSync(join(root, "src/content/guides"), { recursive: true });
    writeFileSync(
      join(root, "src/content/config.ts"),
      'import { defineCollection, z } from "astro:content";\nexport const collections = { guides: defineCollection({ schema: z.object({ title: z.string(), draft: z.boolean().optional() }) }) };\n',
    );
    writeFileSync(
      join(root, "src/content/guides/intro.mdx"),
      "---\ntitle: Intro\ndraft: true\n---\n\n<Callout>Hi</Callout>\n",
    );
    const outcome = await astroImporter.import(readImportSource(root));
    assert.equal(outcome.pages.length, 1);
    assert.equal(outcome.pages[0]?.destination, "guides/intro.md");
    assert.equal(outcome.pages[0]?.contents, "---\ntitle: Intro\npublished: false\n---\n\n<Callout>Hi</Callout>\n");
    assert.ok(outcome.diagnostics.some((d) => d.id === "astro.mdx" && d.severity === "warning" && d.pos?.file === "src/content/guides/intro.mdx"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("mizzen import astro refuses invalid source and writes valid source with merged _data", async () => {
  const invalid = capture();
  const invalidStatus = await main(["import", "astro", join(DIR, "source")], invalid.io);
  assert.equal(invalidStatus, 1);
  assert.deepEqual(invalid.errors, []);
  assert.match(invalid.logs.join("\n"), /astro\.record/);

  const work = mkdtempSync(join(tmpdir(), "import-astro-valid-"));
  const out = join(work, "out");
  const validSource = join(work, "source");
  try {
    cpSync(join(DIR, "source"), validSource, { recursive: true });
    rmSync(join(validSource, "src/content/blog/broken.md"));
    rmSync(join(validSource, "src/content/blog/incomplete.md"));
    rmSync(join(validSource, "src/content/authors/bad.json"));

    const valid = capture();
    const status = await main(["import", "astro", validSource, "--out", out], valid.io);
    assert.equal(status, 0, valid.logs.join("\n"));
    assert.ok(existsSync(join(out, "_data/authors.yml")));
    assert.ok(existsSync(join(out, "blog/draft-note.md")));
    assert.match(readFileSync(join(out, "blog/draft-note.md"), "utf8"), /^published: false$/m);
    assert.ok(existsSync(join(out, "blog/diagram.svg")));
    assert.ok(existsSync(join(out, "mizzen.yml")));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
