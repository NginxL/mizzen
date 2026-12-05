# Engine contracts

The TypeScript types every engine, output, and theme task codes against. The entry holds types and version numbers only, and still runs no code.

**Changing a type here needs a design note.** The contracts are frozen: a change names the type and the units it affects in its description. A task that needs a different type stops and asks for that change instead of editing these files.

## Version numbers

`version.ts` exports `THEME_CONTRACT_MAJOR` (1) and `THEME_CONTRACT_MINOR` (7). Contract 1.0 is the 0.2.7 theme surface, 1.1 is 0.2.8, and later minors add the page visibility and access state, ask render props, API playground, deploy manifest, interactive example payload, and editorial state (see `site/theme-contract.md`), so a theme can read which contract it was written against. A breaking change to a theme-facing type bumps the major; an additive one bumps the minor. Every runtime export of the entry is an integer constant whose name ends in `_VERSION`, `_MAJOR`, or `_MINOR`. `test/contracts-import.test.ts` checks that naming and lists each constant by name, so a new version number adds one line there.

`TOOL_CONTRACT_VERSION` (1) versions the tool contract in `tool.ts`, on its own schedule; see `docs/design/tool-island.md`. It is defined in `version.ts`, not `tool.ts`, so the entry still loads only the version module.

`CLIENT_CONTRACT_VERSION` stays with the client adapter and is not the theme version. It versions the contract between the engine and agent clients, which changes on its own schedule and which a theme never consumes. Folding it into the theme numbers would force theme releases for client changes, and the reverse.

**Design note for this change:** it adds `version.ts` and two runtime exports to `index.ts`. Units affected: the contracts entry (`@velella/mizzen/contracts`), `test/contracts-import.test.ts` (the entry is no longer types only), and themes, which may now read the numbers. No existing type changes.

Import from `index.ts` inside the engine; the theme may `import type` from here and imports nothing else from the engine.

| File | Types |
| --- | --- |
| `source.ts` | `SourcePos`, stable source identity |
| `evidence.ts` | `EvidenceVocabularyInput`, `EvidenceVocabularyReport`, `EvidenceRecord`, `EvidenceState`, `EvidenceReason`, `EvidenceSource`, `EvidenceSnapshotBinding`, `EvidenceObservation`, `EvidenceProblem` |
| `claim-coverage.ts` | `ClaimCoverageInput`, `ClaimCoverageReport`, `ClaimCoverageClaim`, `ClaimCoverageCitation`, `ClaimCoverageCounts`, `ClaimCoverageProblem` |
| `source-tour.ts` | `SourceTourInput`, `SourceTourReport`, `SourceTourStop`, `SourceTourSource`, `SourceTourProblem` |
| `unknown-evidence.ts` | `UnknownEvidenceInput`, `UnknownEvidenceReport`, `UnknownEvidenceEntry`, `UnknownEvidenceCitation`, `UnknownEvidenceCounts`, `UnknownEvidenceProblem`, `UnknownEvidenceComparison` |
| `organization-trust-map.ts` | `OrganizationTrustMapInput`, `OrganizationTrustMap`, `TrustMapRepository`, `TrustMapEntry`, `TrustMapCitation`, `TrustMapUnknown`, `TrustMapVerification`, `TrustMapCounts`, `OrganizationTrustMapProblem` |
| `change-impact-story.ts` | `ChangeImpactStoryInput`, `ChangeImpactStory`, `ChangeImpactPrediction`, `ChangeImpactObservation`, `ChangeImpactNode`, `ChangeImpactCitation`, `ChangeImpactUnmatched`, `ChangeImpactDifference`, `ChangeImpactCounts`, `ChangeImpactStoryProblem` |
| `permissions.ts` | `AccessPolicy` and its parts, `PortablePolicyDecision`, `PolicyDecisionInput`, `PolicyDecisionReport` |
| `diagnostic.ts` | `Diagnostic`, `Severity` |
| `config.ts` | `SiteConfig` and its parts |
| `content.ts` | `Page`, `Heading`, `FrontMatter`, `Site` |
| `nav.ts` | `NavItem`, `NavTree`, `Trail`, `Pager` |
| `output.ts` | `Output`, `OutputFile`, `OutputContext` |
| `render.ts` | `Layout`, `Chrome`, `Component` and their props, `Island`, `Head` |
| `plugin.ts` | `Plugin` and its hooks, `ExtensionManifest` and its preflight result |
| `plugin.ts` | `Plugin` and its hooks |
| `version.ts` | `THEME_CONTRACT_MAJOR`, `THEME_CONTRACT_MINOR`, `TOOL_CONTRACT_VERSION`, `EVIDENCE_VOCABULARY_VERSION`, `EVIDENCE_REPORT_INTEROP_VERSION`, `POLICY_DECISION_VERSION`, `CHANGE_CONFORMANCE_VERSION`, `CONSUMER_SDK_VERSION`, `PRODUCER_SDK_VERSION`, `STABILITY_CONTRACT_VERSION`, `CHANGE_PROOF_CARD_VERSION`, `CLAIM_COVERAGE_VERSION`, `SOURCE_TOUR_VERSION`, `UNKNOWN_EVIDENCE_MAP_VERSION`, `CHANGE_IMPACT_STORY_VERSION`, `DECISION_PROVENANCE_VERSION`, `EXTENSION_MANIFEST_VERSION`, `ORGANIZATION_TRUST_MAP_VERSION`, `VERIFIED_DIFF_SHARE_VERSION`, `AGENT_HANDOFF_VERSION`, `CITATION_QUALITY_VERSION`, `RELEASE_EVIDENCE_PACK_VERSION`, `VERIFICATION_TIMELINE_VERSION`, `REPRODUCIBILITY_COMPARISON_VERSION`, `READTHEDOCS_CONFIG_VERSION`, `NEXTRA_IMPORT_VERSION`, `HUGO_IMPORT_VERSION`, `DOCSIFY_IMPORT_VERSION`, `ASTRO_COLLECTIONS_VERSION` |
| `agent-handoff.ts` | `AgentHandoffInput`, `AgentHandoffProof`, `AgentHandoffAccess`, `AgentHandoffCheck`, `AgentHandoffRemaining`, `AgentHandoffProblem`, `AgentHandoffResult`, `AgentHandoffVerification`, `AgentHandoffVerifyOptions`, `AgentHandoffReplay` |
| `theme.ts` | `ThemeSocial`, `ThemeSocialResolved` (the theme's social card templates, tokens, and fonts) |
| `tool.ts` | `ToolModule`, `ToolInput`, `ToolContext`, `ToolResult` and their parts |

Every exported type has a doc comment. Types are `readonly` throughout: a stage returns a new value instead of changing its input.
| `citation-quality.ts` | `CitationQualityInput`, `CitationQualityReport`, `CitationQualityAnswer`, `CitationQualityClaim`, `CitationQualityCitation`, `CitationQualityScore`, `CitationQualityProblem` |
| `release-evidence.ts` | `ReleaseEvidencePack`, `ReleaseEvidenceCheck`, `ReleaseEvidenceArtifact`, `ReleaseEvidenceVerification` |
| `verification-timeline.ts` | `VerificationTimeline`, `VerificationTimelineInput`, `VerificationTimelineEntry`, `VerificationTimelineEntryKind`, `VerificationTimelineAccess`, `VerificationTimelineGap`, `VerificationTimelineGapCode`, `VerificationTimelineProblem`, `VerificationTimelineResult` |
| `reproducibility.ts` | `ReproducibilityComparisonInput`, `ReproducibilityComparison`, `ReproducibilityBuild`, `ReproducibilityBuildReceipt`, `ReproducibilityDifference`, `ReproducibilityProblem` |
| `astro.ts` | `AstroCollectionsFile`, `AstroCollectionsSite`, `AstroCollection`, `AstroSchemaField`, `AstroRecord`, `AstroReference`, `AstroCollectionsResult` (the declared Astro collections and their records) |
| `nextra.ts` | `NextraSite`, `NextraSiteFile`, `NextraUrl`, `NextraFolder`, `NextraComponent` (the parsed Nextra page order and component report) |
| `readthedocs.ts` | `ReadTheDocsConfiguration`, `ReadTheDocsSetting`, `ReadTheDocsTool` (the parsed host configuration and its positioned report) |
| `hugo.ts` | `HugoConfiguration`, `HugoSetting`, `HugoTaxonomy`, `HugoPage`, `HugoShortcode` (the parsed site configuration and one converted page) |
| `docsify.ts` | `DocsifyConfiguration`, `DocsifySetting`, `DocsifyPlugin`, `DocsifyAlias` (the parsed shell configuration and its positioned report) |
