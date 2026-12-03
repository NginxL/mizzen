/** A real built preview for the deploy-preview tests: a theme, a site, a build, and its fingerprint. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DeployEvidence } from "../src/contracts/output.ts";
import { fingerprint, type BuildRecord } from "../src/outputs/build-hash.ts";
import { build } from "../src/pipeline/build.ts";

/** One built preview and the temporary folder that holds it. */
export interface DeployFixture {
  /** The fresh temporary folder; `rmSync(parent, { recursive: true, force: true })` cleans everything. */
  readonly parent: string;
  /** The site root. */
  readonly root: string;
  /** The output folder. */
  readonly out: string;
  /** The one-layout theme. */
  readonly themeRoot: string;
  /** The fingerprint of the output folder. */
  readonly record: BuildRecord;
  /** The base path the build used. */
  readonly basePath: string;
}

/** Writes `files` under `root`, creating their folders. */
export function tree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** A theme with one `doc` layout, so a build needs nothing else. */
export function previewTheme(root: string): string {
  const dir = join(root, "theme");
  tree(dir, {
    "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
    "layouts/doc.ts":
      'export default (p: any) => `<html><head><title>${p.page.title}</title></head><body>${p.page.html}</body></html>`;\n',
  });
  return dir;
}

/** Builds a small site into a fresh temporary folder and fingerprints what it wrote. */
export async function deployFixture(
  options: { readonly basePath?: string; readonly pages?: Readonly<Record<string, string>> } = {},
): Promise<DeployFixture> {
  const parent = mkdtempSync(join(tmpdir(), "deploy-previews-"));
  const themeRoot = previewTheme(parent);
  const root = join(parent, "site");
  tree(root, {
    "mizzen.yml": "title: Deploy previews\n",
    ...(options.pages ?? {
      "index.md": "---\ntitle: Home\nlayout: doc\n---\n\nHello from the preview.\n",
    }),
  });
  const out = join(parent, "out");
  const basePath = options.basePath ?? "/preview/pr-1";
  await build({ root, out, themeRoot, defaultLayout: "doc", basePath, preview: { canonicalBase: "https://preview.example.com/" } });
  return { parent, root, out, themeRoot, record: await fingerprint(out), basePath };
}

/** The fixture's fingerprint as the manifest's evidence. */
export function evidenceOf(fixture: DeployFixture): DeployEvidence {
  return { hash: fixture.record.hash, files: fixture.record.files };
}

/** Removes a fixture's temporary folder. */
export function clean(fixture: DeployFixture): void {
  rmSync(fixture.parent, { recursive: true, force: true });
}
