/** The fixture every Ask Docs test shares: one small site with public, restricted, and localized blocks. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildModel } from "../../src/model/build.ts";
import {
  buildAskIndex,
  createAskProvider,
  type AskIndex,
  type AskProvider,
  type AskProviderAnswer,
  type AskProviderRequest,
} from "../../src/knowledge/ask.ts";
import type { Site } from "../../src/contracts/content.ts";

export const PUBLIC_CANARY = "public-answer-canary-029";
export const PRIVATE_CANARY = "private-block-canary-029";
export const INTERNAL_CANARY = "internal-page-canary-029";
export const FARSI_CANARY = "فارسی-پاسخ-029";
export const INSTALL_BLOCK = "install";
export const FARSI_BLOCK = "nasb";
export const INTERNAL_BLOCK = "internal";

/** Writes each file under `root`, creating its folders. */
function tree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** The site files. A block-level private directive and a page-level internal audience cover both filters. */
function files(): Record<string, string> {
  return {
    "mizzen.yml": "title: Ask Docs\ndescription: Ask the docs.\n",
    "index.md": [
      "---",
      "title: Home",
      "---",
      "",
      `Welcome to Mizzen. ${PUBLIC_CANARY}`,
      "",
    ].join("\n"),
    "install.md": [
      "---",
      "title: Install",
      "---",
      "",
      `# Install {#${INSTALL_BLOCK}}`,
      "",
      "Run `npm install mizzen` to install the command line.",
      "",
      ":::private",
      PRIVATE_CANARY,
      ":::",
      "",
    ].join("\n"),
    "internal.md": [
      "---",
      "title: Internal notes",
      "visibility: [internal]",
      "---",
      "",
      `# Internal {#${INTERNAL_BLOCK}}`,
      "",
      `${INTERNAL_CANARY} is for staff.`,
      "",
    ].join("\n"),
    "fa.md": [
      "---",
      "title: راهنما",
      "lang: fa",
      "---",
      "",
      `# نصب {#${FARSI_BLOCK}}`,
      "",
      `دستور نصب را اجرا کنید. ${FARSI_CANARY}`,
      "",
    ].join("\n"),
  };
}

/** A built model and its index, versioned `v1`, with the snapshot computed from the content. */
export interface AskFixture {
  readonly root: string;
  readonly site: Site;
  readonly index: AskIndex;
  cleanup(): void;
}

export async function askFixture(audience?: readonly string[]): Promise<AskFixture> {
  const root = mkdtempSync(join(tmpdir(), "ask-docs-"));
  tree(root, files());
  const { site, diagnostics } = await buildModel(root, {
    updateBlocks: true,
    ...(audience === undefined ? {} : { audience }),
  });
  if (diagnostics.length > 0) throw new Error(`ask fixture has diagnostics: ${JSON.stringify(diagnostics)}`);
  return {
    root,
    site,
    index: buildAskIndex(site, { version: "v1" }),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** A fake provider bound to the fixture definition. Its transport records every request it receives. */
export function fakeProvider(
  answer: (request: AskProviderRequest) => AskProviderAnswer | Promise<AskProviderAnswer>,
): { readonly provider: AskProvider; readonly requests: AskProviderRequest[] } {
  const requests: AskProviderRequest[] = [];
  const created = createAskProvider(
    {
      contractVersion: 1,
      name: "fake",
      endpoint: "https://provider.example.test/answer",
      model: { name: "fixture-model", version: "v1" },
      credential: { kind: "none" },
      capabilities: ["answer"],
    },
    {
      ask: async (request) => {
        requests.push(request);
        return answer(request);
      },
    },
  );
  if (created.provider === undefined) throw new Error(JSON.stringify(created.problems));
  return { provider: created.provider, requests };
}

/** The cited `page#block` of a fixture page. */
export function blockRef(page: string, block: string): string {
  return `${page}#${block}`;
}
