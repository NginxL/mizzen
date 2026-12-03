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

/** Turns a redacted incident into troubleshooting and workaround proposals that need approval. */
export const INCIDENT_PACK: WorkflowPackManifest = {
  version: 1,
  id: "incident-docs",
  title: "Document a redacted incident",
  packVersion: "1.0.0",
  description:
    "Redact the incident, propose troubleshooting and a workaround with evidence links, and require an approved review before proposing publication.",
  inputs: [
    {
      name: "incident",
      type: "path",
      required: true,
      description: "The synthetic incident record, already redacted.",
    },
    {
      name: "service",
      type: "string",
      required: true,
      description: "The service the incident affected.",
    },
    {
      name: "reporter",
      type: "string",
      secret: true,
      description: "The person who reported it; never echoed in a proposal.",
    },
  ],
  capabilities: ["read:incident", "write:proposal", "publish:proposal"],
  policy: { approval: "human" },
  steps: [
    {
      id: "redact",
      uses: "incident.redact",
      inputs: ["incident"],
      outputs: ["redacted-incident"],
      budget: { contextTokens: 1000, toolCalls: 2, timeMs: 60000 },
      checkpoint: true,
    },
    {
      id: "troubleshoot",
      uses: "incident.troubleshoot",
      inputs: ["incident", "service"],
      outputs: ["troubleshooting"],
      budget: { contextTokens: 3000, toolCalls: 3, timeMs: 120000 },
      checkpoint: true,
    },
    {
      id: "workaround",
      uses: "incident.workaround",
      inputs: ["incident"],
      outputs: ["workaround"],
      budget: { contextTokens: 3000, toolCalls: 3, timeMs: 120000 },
      checkpoint: true,
    },
    {
      id: "publish",
      uses: "publish.propose",
      inputs: ["service"],
      outputs: ["publish-proposal"],
      budget: { contextTokens: 1000, toolCalls: 2, timeMs: 60000 },
      checkpoint: true,
    },
  ],
  outputs: [
    {
      id: "redacted-incident",
      description: "The incident record with every sensitive value removed.",
      evidence: ["redaction-report"],
      checks: ["redaction"],
    },
    {
      id: "troubleshooting",
      description: "The steps that diagnose the incident.",
      evidence: ["evidence-link"],
      checks: ["evidence"],
    },
    {
      id: "workaround",
      description: "The workaround, with the evidence that supports it.",
      evidence: ["evidence-link", "workaround-proposal"],
      checks: ["evidence"],
    },
    {
      id: "publish-proposal",
      description: "The proposed publication, which needs an approved review.",
      evidence: ["evidence-link", "approval"],
      checks: ["approval"],
    },
  ],
  acceptance: [
    { id: "redaction", statement: "The incident record is redacted.", check: "redaction" },
    { id: "evidence", statement: "Every proposal links its evidence.", check: "evidence" },
    {
      id: "publication",
      statement: "A person approves the publication proposal.",
      review: true,
    },
  ],
};

/** Organizes version, changelog, migration, and documentation proposals with their acceptance checks. */
export const RELEASE_PREP_PACK: WorkflowPackManifest = {
  version: 1,
  id: "release-prep",
  title: "Prepare a release",
  packVersion: "1.0.0",
  description:
    "Plan the version, changelog, migration, and documentation changes, then prove every supplied release claim against an executable acceptance check.",
  inputs: [
    {
      name: "version",
      type: "string",
      required: true,
      description: "The version being released, such as 0.2.9.",
    },
    {
      name: "package",
      type: "string",
      required: true,
      description: "The package whose release is prepared.",
    },
  ],
  capabilities: ["read:release", "write:proposal", "check:release"],
  policy: { approval: "none" },
  steps: [
    {
      id: "plan-version",
      uses: "release.version",
      inputs: ["version", "package"],
      outputs: ["version-plan"],
      budget: { contextTokens: 1000, toolCalls: 2, timeMs: 60000 },
      checkpoint: true,
    },
    {
      id: "plan-changelog",
      uses: "release.changelog",
      inputs: ["version"],
      outputs: ["changelog-plan"],
      budget: { contextTokens: 2000, toolCalls: 3, timeMs: 60000 },
      checkpoint: true,
    },
    {
      id: "plan-migration",
      uses: "release.migration",
      inputs: ["version"],
      outputs: ["migration-plan"],
      budget: { contextTokens: 3000, toolCalls: 3, timeMs: 120000 },
      checkpoint: true,
    },
    {
      id: "plan-docs",
      uses: "release.docs",
      inputs: ["version"],
      outputs: ["docs-plan"],
      budget: { contextTokens: 3000, toolCalls: 3, timeMs: 120000 },
      checkpoint: true,
    },
    {
      id: "verify",
      uses: "release.verify",
      inputs: ["package"],
      outputs: ["release-evidence"],
      budget: { contextTokens: 1000, toolCalls: 2, timeMs: 60000 },
      checkpoint: true,
    },
  ],
  outputs: [
    {
      id: "version-plan",
      description: "The package version change.",
      evidence: ["version-diff"],
      checks: ["version"],
    },
    {
      id: "changelog-plan",
      description: "The changelog entries that support the release.",
      evidence: ["changelog-link"],
      checks: ["changelog"],
    },
    {
      id: "migration-plan",
      description: "The migration steps a consumer needs.",
      evidence: ["migration-plan"],
      checks: ["migration"],
    },
    {
      id: "docs-plan",
      description: "The documentation changes that follow the release.",
      evidence: ["docs-link"],
      checks: ["docs"],
    },
    {
      id: "release-evidence",
      description: "The check report that proves every release claim.",
      evidence: ["check-report"],
      checks: ["version", "changelog", "migration", "docs"],
    },
  ],
  acceptance: [
    { id: "version", statement: "The version change is recorded.", check: "version" },
    { id: "changelog", statement: "Every shipped change is in the changelog.", check: "changelog" },
    { id: "migration", statement: "The migration guide covers the change.", check: "migration" },
    { id: "docs", statement: "The documentation changes pass their check.", check: "docs" },
  ],
};

/** Every shipped workflow pack, in a stable order. */
export const WORKFLOW_PACKS: readonly WorkflowPackManifest[] = [
  API_CHANGE_PACK,
  DOCS_MIGRATION_PACK,
  INCIDENT_PACK,
  RELEASE_PREP_PACK,
];
