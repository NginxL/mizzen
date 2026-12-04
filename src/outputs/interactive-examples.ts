/**
 * Publishes each interactive example's allowed files at a content-addressed URL, plus its provider manifests and one
 * site report (#1878). Only files the declaration listed are written, so no private or unlisted file can leak.
 */
import type { Page, Site } from "../contracts/content.ts";
import type { ExampleEmbed, InteractiveExample } from "../contracts/render.ts";
import type { Output, OutputFile } from "../contracts/output.ts";
import { underBase } from "./manifest.ts";

/** Compares by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The output path of a published URL, with the site `base` stripped. */
function pathOf(url: string, base: string): string {
  return underBase(url, base).replace(/^\//, "");
}

/** The stable report row of one example: its state and links, without the code. */
function rowOf(page: Page, example: InteractiveExample, base: string) {
  return {
    name: example.name,
    source: page.source.file,
    state: example.state,
    runtime: example.runtime,
    dependencies: example.dependencies,
    files: example.assets.map((asset) => ({ path: asset.path, url: asset.url, sha256: asset.sha256, bytes: asset.bytes })),
    embeds: example.embeds.map((embed) => ({ provider: embed.provider, active: embed.active, ...(embed.url === undefined ? {} : { url: embed.url }) })),
    manifests: {
      stackblitz: `${base}/examples/${example.name}/stackblitz.json`,
      codesandbox: `${base}/examples/${example.name}/codesandbox.json`,
    },
    fallback: `${base}/examples/${example.name}/fallback.html`,
  };
}

/** One manifest file, with a fixed key order. */
function manifestOf(example: InteractiveExample, embed: ExampleEmbed, base: string): OutputFile {
  return {
    path: `examples/${example.name}/${embed.provider}.json`,
    contents: `${JSON.stringify(embed, null, 2)}\n`,
  };
}

/**
 * Writes every published example file, both provider manifests, the static fallback, and `interactive-examples.json`.
 * A site without a declaration writes nothing.
 */
export const interactiveExamples: Output = {
  name: "interactive-examples",
  async run(site: Site): Promise<readonly OutputFile[]> {
    const files: OutputFile[] = [];
    const rows: ReturnType<typeof rowOf>[] = [];
    for (const page of [...site.pages].sort((a, b) => byCodePoint(a.url, b.url))) {
      const example = page.example;
      if (example === undefined) continue;
      rows.push(rowOf(page, example, site.config.base));
      for (const file of example.files) {
        files.push({ path: pathOf(file.url, site.config.base), contents: file.code });
      }
      for (const embed of example.embeds) files.push(manifestOf(example, embed, site.config.base));
      if (example.fallback.html !== "") {
        files.push({ path: `examples/${example.name}/fallback.html`, contents: `${example.fallback.html}\n` });
      }
    }
    if (rows.length === 0) return [];
    files.sort((a, b) => byCodePoint(a.path, b.path));
    return [
      ...files,
      {
        path: "interactive-examples.json",
        contents: `${JSON.stringify({ version: 1, examples: rows.sort((a, b) => byCodePoint(a.name, b.name)) }, null, 2)}\n`,
      },
    ];
  },
};
