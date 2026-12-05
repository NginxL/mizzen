import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { AstroCollectionsFile } from "../src/contracts/index.ts";
import { readAstroCollectionsOf } from "../src/import/astro/collections.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/astro-collections-import/", import.meta.url));

interface Expected {
  readonly version: number;
  readonly format: string;
  readonly contentRoot: string;
  readonly collections: readonly unknown[];
  readonly records: readonly unknown[];
  readonly diagnostics: readonly { readonly id: string; readonly severity: string; readonly file: string; readonly line: number; readonly message: string }[];
}

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** Every file under the fixture's `source/` that is `.ts`, `.md`, `.json`, or `.yaml`, read as the reader takes them. */
function filesOf(input: Readonly<Record<string, string>>): readonly AstroCollectionsFile[] {
  return Object.entries(input).map(([path, text]) => ({ path, text }));
}

const CONFIG = `import { defineCollection, reference, z } from "astro:content";

const posts = defineCollection({
  schema: z.object({
    title: z.string(),
    draft: z.boolean().optional(),
    released: z.coerce.date(),
    author: reference("authors"),
  }),
});

export const collections = { posts };
`;

test("the fixture reads its collections, records, drafts, references, and positioned problems", () => {
  const expected = fixture<Expected>("expected.json");
  const source = readFileSync(join(DIR, "source/src/content/config.ts"), "utf8");
  const files = filesOf({
    "src/content/config.ts": source,
    "src/content/blog/first-post.md": readFileSync(join(DIR, "source/src/content/blog/first-post.md"), "utf8"),
    "src/content/blog/draft-note.md": readFileSync(join(DIR, "source/src/content/blog/draft-note.md"), "utf8"),
    "src/content/blog/broken.md": readFileSync(join(DIR, "source/src/content/blog/broken.md"), "utf8"),
    "src/content/blog/incomplete.md": readFileSync(join(DIR, "source/src/content/blog/incomplete.md"), "utf8"),
    "src/content/authors/ada.json": readFileSync(join(DIR, "source/src/content/authors/ada.json"), "utf8"),
    "src/content/authors/grace.yaml": readFileSync(join(DIR, "source/src/content/authors/grace.yaml"), "utf8"),
    "src/content/authors/bad.json": readFileSync(join(DIR, "source/src/content/authors/bad.json"), "utf8"),
    "src/content/notes/private.md": readFileSync(join(DIR, "source/src/content/notes/private.md"), "utf8"),
  });

  const result = readAstroCollectionsOf(files);
  assert.ok(result.site !== undefined);
  assert.deepEqual(
    { version: result.site.version, format: result.site.format, contentRoot: result.site.contentRoot, collections: result.site.collections, records: result.site.records },
    { version: expected.version, format: expected.format, contentRoot: expected.contentRoot, collections: expected.collections, records: expected.records },
  );
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.file, finding.pos?.line, finding.message]),
    expected.diagnostics.map((finding) => [finding.id, finding.severity, finding.file, finding.line, finding.message]),
  );
});

test("the reader returns the same document whatever order it receives the files in", () => {
  const files = filesOf({
    "src/content/config.ts": CONFIG,
    "src/content/authors/ada.json": '{"name":"Ada"}',
    "src/content/posts/hello.md": "---\ntitle: Hello\nreleased: 2026-01-01\nauthor: ada\n---\n\nBody.\n",
  });
  assert.deepEqual(readAstroCollectionsOf([...files].reverse()), readAstroCollectionsOf(files));
});

test("a missing config or a config without collections refuses the site at its line", () => {
  const missing = readAstroCollectionsOf(filesOf({ "src/content/blog/post.md": "# Post\n" }));
  assert.equal(missing.site, undefined);
  assert.deepEqual(
    missing.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.file, finding.pos?.line]),
    [["astro.config-missing", "error", "src/content/config.ts", 1]],
  );

  const empty = readAstroCollectionsOf(filesOf({ "src/content/config.ts": "export const pages = [];\n" }));
  assert.equal(empty.site, undefined);
  assert.deepEqual(
    empty.diagnostics.map((finding) => [finding.id, finding.pos?.line]),
    [["astro.collections-missing", 1]],
  );
});

test("an inline defineCollection, a spread entry, and an unreadable value are each reported where they stand", () => {
  const result = readAstroCollectionsOf(
    filesOf({
      "src/content/config.ts": `export const collections = {
  inline: defineCollection({ schema: z.object({ title: z.string() }) }),
  ...extra,
  named: buildCollection(),
};
`,
      "src/content/inline/a.md": "---\ntitle: A\n---\n",
      "src/content/named/a.md": "# A\n",
    }),
  );
  assert.ok(result.site !== undefined);
  assert.deepEqual(
    result.site.collections.map((collection) => [collection.name, collection.fields.length]),
    [
      ["inline", 1],
      ["named", 0],
    ],
  );
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.line]),
    [
      ["astro.config-unsupported", "warning", 3],
      ["astro.config-unsupported", "warning", 4],
    ],
  );
});

test("a loader, a non-object schema, a spread field, and an unsupported chain are reported without guessing", () => {
  const result = readAstroCollectionsOf(
    filesOf({
      "src/content/config.ts": `export const collections = {
  posts: defineCollection({
    loader: glob({ pattern: "**/*.md", base: "./src/posts" }),
    schema: z.object({
      ...shared,
      title: z.string().min(1),
      tags: z.array(z.string()),
    }),
  }),
  pages: defineCollection({ schema: importedSchema }),
};
`,
      "src/content/posts/a.md": "---\ntitle: A\n---\n",
    }),
  );
  assert.ok(result.site !== undefined);
  const posts = result.site.collections.find((collection) => collection.name === "posts")!;
  assert.deepEqual(
    posts.fields.map((field) => [field.name, field.type, field.required]),
    [
      ["title", undefined, false],
      ["tags", undefined, false],
    ],
  );
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.line]),
    [
      ["astro.loader", "warning", 3],
      ["astro.schema-unsupported", "warning", 5],
      ["astro.schema-unsupported", "warning", 6],
      ["astro.schema-unsupported", "warning", 7],
      ["astro.schema-unsupported", "warning", 10],
    ],
  );
});

test("a reference to an undeclared collection and a repeated entry id are errors at their line", () => {
  const result = readAstroCollectionsOf(
    filesOf({
      "src/content/config.ts": CONFIG,
      "src/content/posts/a.md": "---\ntitle: A\nreleased: 2026-01-01\nauthor: ghost\n---\n",
      "src/content/posts/a.mdx": "---\ntitle: A again\nreleased: 2026-01-02\nauthor: ghost\n---\n",
    }),
  );
  assert.ok(result.site !== undefined);
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.file, finding.pos?.line]),
    [
      ["astro.record-duplicate", "error", "src/content/posts/a.mdx", 2],
      ["astro.reference", "error", "src/content/posts/a.md", 4],
      ["astro.reference", "error", "src/content/posts/a.mdx", 4],
    ],
  );
  assert.equal(result.site.records[0]?.draft, false);
});
