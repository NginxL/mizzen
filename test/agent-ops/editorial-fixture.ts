import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EditorialEntry } from "../../src/contracts/index.ts";

/** Writes `files` under `root`, creating their folders. */
export function tree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** A minimal theme and the site it renders; `files` are added under the site root. */
export function editorialSite(parent: string, files: Record<string, string> = {}): { site: string; theme: string } {
  const theme = join(parent, "theme");
  tree(theme, {
    "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
    "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
  });
  const site = join(parent, "site");
  tree(site, {
    "mizzen.yml": ["title: Editorial", "url: https://example.test", ""].join("\n"),
    ...files,
  });
  return { site, theme };
}

/** Writes an `editorial.lock.json` with the given page records. */
export function writeEditorialLock(root: string, pages: readonly EditorialEntry[]): void {
  writeFileSync(join(root, "editorial.lock.json"), `${JSON.stringify({ version: 1, pages }, null, 2)}\n`);
}

/** One page record with the given fields; the page path and state are required. */
export function editorialEntry(fields: Pick<EditorialEntry, "page" | "state"> & Partial<EditorialEntry>): EditorialEntry {
  return fields;
}

/** A page's source as the engine reads it: front matter and a body the tests know. */
export function markdownPage(title: string, body: string, frontMatter = ""): string {
  return ["---", `title: ${title}`, ...(frontMatter === "" ? [] : [frontMatter]), "---", "", body, ""].join("\n");
}
