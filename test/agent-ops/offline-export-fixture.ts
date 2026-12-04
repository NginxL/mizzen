import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Writes `files` under `root`, creating their folders. */
export function offlineTree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** One page's source as the engine reads it: front matter and a body. */
export function offlinePage(title: string, body: string, frontMatter: readonly string[] = []): string {
  return ["---", `title: ${title}`, ...frontMatter, "---", "", body, ""].join("\n");
}

/** A minimal theme and the site it renders; `files` are added under the site root. */
export function offlineSite(parent: string, files: Record<string, string> = {}): { site: string; theme: string } {
  const theme = join(parent, "theme");
  offlineTree(theme, {
    "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
    "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
  });
  const site = join(parent, "site");
  offlineTree(site, {
    "mizzen.yml": ["title: Offline Handbook", "url: https://example.test", "description: A portable handbook.", ""].join("\n"),
    ...files,
  });
  return { site, theme };
}

/** The navigation a fixture site uses: a guide group with the pages it lists. */
export function guideNavigation(entries: readonly (readonly [string, string])[]): string {
  return [
    "main:",
    "  - title: Guide",
    "    children:",
    ...entries.flatMap(([title, url]) => [`      - title: ${title}`, `        url: ${url}`]),
    "",
  ].join("\n");
}
