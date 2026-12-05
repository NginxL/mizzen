/** The theme contract major version: bumped when a theme-facing contract type changes incompatibly. 1 describes the 0.2.7 through 0.2.9 theme surface. */
export const THEME_CONTRACT_MAJOR = 1;

/** The theme contract minor version: bumped when a theme-facing contract type gains something additive. 0 is the 0.2.7 surface; 1 is 0.2.8, which added the tool island, the table-of-contents range, and the social image template; 2 added page visibility and the site access state; 3 added the ask render props; 4 added the API playground and example data; 5 added the deploy manifest, adapter, receipt, and preview comment types; 6 adds the interactive example payload; 7 adds the editorial state, queue, and withheld page; 8 adds the offline export documents and receipt. */
export const THEME_CONTRACT_MINOR = 11;

/** The tool contract version: bumped when `ToolModule`, `ToolInput`, `ToolContext`, or `ToolResult` changes incompatibly. */
export const TOOL_CONTRACT_VERSION = 1;

/** The gateway session contract version this build writes and reads. */
export const GATEWAY_SESSION_VERSION = 1;

/** The sandbox execution profile version this build writes and reads. */
export const SANDBOX_PROFILE_VERSION = 1;

/** The API playground contract version this build writes: the manifest and the renderer data the theme reads. */
export const PLAYGROUND_CONTRACT_VERSION = 1;

/** The evidence vocabulary format: the states, reasons, source, and snapshot binding one evidence record is read with. */
export const EVIDENCE_VOCABULARY_VERSION = 1;

/** The normalized report format: SARIF, JUnit, and coverage mapped to evidence bound to a source and snapshot. */
export const EVIDENCE_REPORT_INTEROP_VERSION = 1;

/** The Portable Policy Decision format: one allow/deny with actor, resource, policy fingerprint, and approval. */
export const POLICY_DECISION_VERSION = 1;

/** The change conformance manifest and report format: cases, their public expectation, and an explicit outcome. */
export const CHANGE_CONFORMANCE_VERSION = 1;

/** The offline change attestation format: one detached signature over an envelope or receipt and its snapshot. */
export const CHANGE_ATTESTATION_VERSION = 1;

/** The Independent Read-only Consumer SDK format: reading, verifying, and diffing Portable Knowledge Bundles. */
export const CONSUMER_SDK_VERSION = 1;

/** The Independent Producer SDK: the assembly, validation, and writing surface an external generator calls. */
export const PRODUCER_SDK_VERSION = 1;

/** The Public Stability and Migration format: one surface snapshot, its migration, and its compatibility report. */
export const STABILITY_CONTRACT_VERSION = 1;

/** The public change proof card: the shareable JSON document and SVG picture built from an envelope and a receipt. */
export const CHANGE_PROOF_CARD_VERSION = 1;

/** The Claim Coverage Map: the public claims-to-evidence map, its JSON document, and its HTML page. */
export const CLAIM_COVERAGE_VERSION = 1;

/** The Unknown Evidence Map: the public unknowns report, its JSON document, its HTML page, and its reconciliation. */
export const UNKNOWN_EVIDENCE_MAP_VERSION = 1;

/** The Change Impact Story: the public predicted-versus-observed impact report, its JSON document, and its HTML page. */
export const CHANGE_IMPACT_STORY_VERSION = 1;

/** The decision provenance story: the shareable JSON document and HTML page that follow a decision through supersession. */
export const DECISION_PROVENANCE_VERSION = 1;

/** The Source-guided Documentation Tour: the public docs-to-source tour, its JSON document, and its HTML page. */
export const SOURCE_TOUR_VERSION = 1;

/** The Citation Quality Lab: the public answer-scoring report, its JSON document, and its HTML page. */
export const CITATION_QUALITY_VERSION = 1;

/** The Shareable Verified Semantic Diff: the public input, JSON report, and HTML rendering of a verified change. */
export const VERIFIED_DIFF_SHARE_VERSION = 1;

/** The Shareable Migration Proof Card: the public migration fidelity card built from an import's accuracy and coverage. */
export const MIGRATION_PROOF_CARD_VERSION = 1;

/** The local extension manifest format: capabilities, the requested permissions, and the entry digest. */
export const EXTENSION_MANIFEST_VERSION = 1;

/** The Agent Handoff Proof: the shareable bundle of task, change, evidence, checks, remaining work, and replayable trace. */
export const AGENT_HANDOFF_VERSION = 1;

/** The Multi-repository Trust Map: the combined map of knowledge, evidence, verification, and unknowns, its JSON, and its HTML. */
export const ORGANIZATION_TRUST_MAP_VERSION = 1;

/** The public release evidence pack: release provenance, docs and code checks, and the carried file digests. */
export const RELEASE_EVIDENCE_PACK_VERSION = 1;

/** The Verification Timeline: the HTML and JSONL projection of a trace's task, change, check, approval, and publish proposal. */
export const VERIFICATION_TIMELINE_VERSION = 1;

/** The Public Reproducibility Comparison: the public input, JSON report, and HTML rendering of two isolated builds. */
export const REPRODUCIBILITY_COMPARISON_VERSION = 1;

/** The Read the Docs host configuration import: the parsed setting document and its positioned report. */
export const READTHEDOCS_CONFIG_VERSION = 1;

/** The Nextra site import: the parsed page order, the source and destination URL of each page, and its component report. */
export const NEXTRA_IMPORT_VERSION = 1;

/** The Astro content collections import: the declared collections, their records, drafts, references, and positioned problems. */
export const ASTRO_COLLECTIONS_VERSION = 1;

/** The Public Proof Explainer: the claim, limitation, and skipped-or-unexecuted explanation of a verification receipt, its JSON, and its Markdown. */
export const PROOF_EXPLAINER_VERSION = 1;

/** The Hugo site import: the parsed configuration, the converted page documents, and their positioned report. */
export const HUGO_IMPORT_VERSION = 1;

/** The Docsify shell import: the parsed `window.$docsify` document and its positioned report. */
export const DOCSIFY_IMPORT_VERSION = 1;

/** The source-bound localization review report. */
export const TRANSLATION_REVIEW_VERSION = 1;

/** The saved Jupyter notebook import and its positioned migration report. */
export const JUPYTER_IMPORT_VERSION = 1;

/** The hosting configuration import: Netlify and Vercel settings translated to Mizzen config with positioned semantic differences. */
export const HOSTING_CONFIG_IMPORT_VERSION = 1;

/** The version archive migration: archived version routes, canonical URLs, banners, and equivalent-page links. */
export const VERSION_ARCHIVE_MIGRATION_VERSION = 1;
