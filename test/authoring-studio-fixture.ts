import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AccessPolicy, AgentIdentity } from "../src/contracts/permissions.ts";

/** The committed authoring-studio fixture. */
export const STUDIO_FIXTURE = fileURLToPath(new URL("../fixtures/authoring-studio/site", import.meta.url));

/** A temporary copy of the fixture, removed by {@link cleanupStudio}. */
export function copyStudioFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "authoring-studio-"));
  cpSync(STUDIO_FIXTURE, root, { recursive: true });
  return root;
}

export function cleanupStudio(root: string): void {
  rmSync(root, { recursive: true, force: true });
}

/** The writer identity every studio test uses. */
export const STUDIO_IDENTITY: AgentIdentity = { agent: "agent-writer", client: "cli/1.0", credential: "key-writer" };

/** A policy that may read and write the fixture pages and assets, with no approval needed. */
export function studioPolicy(overrides: Partial<AccessPolicy> = {}): AccessPolicy {
  return {
    version: 1,
    task: "studio",
    capabilities: { read: true, write: true, execute: false, network: false, publish: false },
    read: { public: true, audiences: [] },
    write: {
      paths: ["docs/*.md", "assets/**"],
      scope: { pages: ["**"], blocks: ["**"], collections: ["**"], files: ["docs/*.md", "assets/**"] },
    },
    check: { runners: [] },
    network: { destinations: [], stages: [] },
    approvals: { read: false, write: false, execute: false, network: false, publish: false },
    ...overrides,
  };
}
