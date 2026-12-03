/**
 * The workflow packs Mizzen ships.
 *
 * Each pack is data: a versioned manifest with its parameters, checkpointed steps, outputs,
 * evidence kinds, checks, and acceptance criteria. The executor for a step is supplied by the
 * caller, so a shipped pack declares the work without embedding a tool, a model, or a network call.
 * Every pack's lock is derived from its manifest with `buildWorkflowPackLock`.
 */
import type { WorkflowPackManifest } from "../contracts/task.ts";

/** Plans SDK and documentation proposals from API surface and behavior evidence. */
export const API_CHANGE_PACK: WorkflowPackManifest = {
  version: 1,
  id: "api-change",
  title: "Plan an API change across the SDK and the docs",
  packVersion: "1.0.0",
  description:
    "Read the changed API surface, propose the SDK and documentation updates, then verify both against their executable checks.",
  inputs: [
    {
      name: "surface",
      type: "path",
      required: true,
      description: "The API surface report that records the changed signatures.",
    },
    {
      name: "package",
      type: "string",
      required: true,
      description: "The package whose SDK and documentation change.",
    },
  ],
  capabilities: ["read:api-surface", "write:sdk-proposal", "write:docs-proposal"],
  policy: { approval: "none" },
  steps: [
    {
      id: "read-surface",
      uses: "api.surface",
      inputs: ["surface"],
      outputs: ["surface-report"],
      budget: { contextTokens: 2000, toolCalls: 2, timeMs: 60000 },
      checkpoint: true,
    },
    {
      id: "propose-sdk",
      uses: "api.propose",
      inputs: ["surface", "package"],
      outputs: ["sdk-proposal"],
      budget: { contextTokens: 4000, toolCalls: 4, timeMs: 120000 },
      checkpoint: true,
    },
    {
      id: "propose-docs",
      uses: "docs.propose",
      inputs: ["surface", "package"],
      outputs: ["docs-proposal"],
      budget: { contextTokens: 4000, toolCalls: 4, timeMs: 120000 },
      checkpoint: true,
    },
    {
      id: "verify",
      uses: "proposal.verify",
      inputs: ["package"],
      outputs: ["verification"],
      budget: { contextTokens: 1000, toolCalls: 2, timeMs: 60000 },
      checkpoint: true,
    },
  ],
  outputs: [
    {
      id: "surface-report",
      description: "The changed signatures, with their before and after shapes.",
      evidence: ["surface-diff"],
      checks: ["api-surface"],
    },
    {
      id: "sdk-proposal",
      description: "The SDK change that follows the new signature.",
      evidence: ["signature-diff", "sdk-proposal"],
      checks: ["sdk-build"],
    },
    {
      id: "docs-proposal",
      description: "The documentation change that follows the new signature.",
      evidence: ["signature-diff", "docs-diff"],
      checks: ["docs-check"],
    },
    {
      id: "verification",
      description: "The check report that proves both proposals.",
      evidence: ["check-report"],
      checks: ["sdk-build", "docs-check"],
    },
  ],
  acceptance: [
    {
      id: "surface",
      statement: "The surface report names every changed signature.",
      check: "api-surface",
    },
    { id: "sdk", statement: "The SDK proposal builds.", check: "sdk-build" },
    { id: "docs", statement: "The documentation proposal passes its check.", check: "docs-check" },
  ],
};

/** Imports external documentation, reports its fidelity, repairs links, and builds the target. */
export const DOCS_MIGRATION_PACK: WorkflowPackManifest = {
  version: 1,
  id: "docs-migration",
  title: "Migrate external documentation",
  packVersion: "1.0.0",
  description:
    "Preview the import, report its fidelity, propose link repairs, and build the target; unresolved content stays visible and blocks a complete-migration claim.",
  inputs: [
    {
      name: "source",
      type: "path",
      required: true,
      description: "The imported source folder, relative to the site root.",
    },
    {
      name: "target",
      type: "path",
      required: true,
      description: "The destination documentation folder, relative to the site root.",
    },
  ],
  capabilities: ["read:import", "write:proposal", "build:docs"],
  policy: { approval: "none" },
  steps: [
    {
      id: "preview",
      uses: "import.preview",
      inputs: ["source", "target"],
      outputs: ["import-preview"],
      budget: { contextTokens: 2000, toolCalls: 2, timeMs: 60000 },
      checkpoint: true,
    },
    {
      id: "fidelity",
      uses: "import.fidelity",
      inputs: ["source"],
      outputs: ["fidelity-report"],
      budget: { contextTokens: 4000, toolCalls: 3, timeMs: 120000 },
      checkpoint: true,
    },
    {
      id: "repair-links",
      uses: "import.links",
      inputs: ["target"],
      outputs: ["link-proposals"],
      budget: { contextTokens: 2000, toolCalls: 3, timeMs: 60000 },
      checkpoint: true,
    },
    {
      id: "build-target",
      uses: "docs.build",
      inputs: ["target"],
      outputs: ["target-build"],
      budget: { contextTokens: 1000, toolCalls: 2, timeMs: 120000 },
      checkpoint: true,
    },
  ],
  outputs: [
    {
      id: "import-preview",
      description: "Every page the import would write, and every page it cannot resolve.",
      evidence: ["import-preview"],
      checks: ["preview"],
    },
    {
      id: "fidelity-report",
      description: "What the import preserved and what it could not.",
      evidence: ["fidelity"],
      checks: ["fidelity"],
    },
    {
      id: "link-proposals",
      description: "Each link the migration would repair.",
      evidence: ["link-proposal"],
      checks: ["links"],
    },
    {
      id: "target-build",
      description: "The built target, plus the proof that nothing is unresolved.",
      evidence: ["build-report"],
      checks: ["target-build", "content-complete"],
    },
  ],
  acceptance: [
    { id: "preview", statement: "The import preview names every page.", check: "preview" },
    { id: "fidelity", statement: "The fidelity report is produced.", check: "fidelity" },
    { id: "links", statement: "Every broken link has a repair proposal.", check: "links" },
    {
      id: "complete-migration",
      statement: "No imported content is unresolved.",
      check: "content-complete",
    },
    { id: "target-build", statement: "The target documentation builds.", check: "target-build" },
  ],
};

/** Every shipped workflow pack, in a stable order. */
export const WORKFLOW_PACKS: readonly WorkflowPackManifest[] = [API_CHANGE_PACK, DOCS_MIGRATION_PACK];
