# Installed-package demo evidence for 0.2.9

The 0.2.9 demo (`v0.2.9-agent-ops-demo.md` in the organization repository) has nine stages. Each stage below names the
shipped acceptance ids that prove it and the committed test that runs them. The demo repeats these checks against the
exact npm version after publication; the pre-release candidate runs the same tests from the packed tarball, and the CI
summary records the candidate commit, Node version, tarball SHA-256, and one result per acceptance case.

| Demo stage | What the demo shows | Acceptance ids | Committed proof |
| --- | --- | --- | --- |
| 1. Migration and preview | A Confluence export imports with an accuracy report, unresolved macros stay visible, the fixed snapshot builds, and the fake host verifies the preview URL. | `acc-029-external-importers-10`, `acc-029-deploy-previews-10` | `test/agent-ops/external-importers-10.test.ts`, `test/agent-ops/deploy-previews-10.test.ts` |
| 2. Reader and developer experience | Ask Docs answers with a block citation, an uncited answer stays unknown, the same query reaches Pagefind and an external index, the playground validates a request, and an interactive example runs in the sandbox. | `acc-029-ask-docs-12`, `acc-029-api-playground-10`, `acc-029-interactive-examples-10`, `acc-029-search-providers-8` | `test/agent-ops/ask-docs-12.test.ts`, `test/agent-ops/api-playground-10.test.ts`, `test/agent-ops/interactive-examples-10.test.ts`, `test/agent-ops/search-providers-8.test.ts` |
| 3. Authoring and editorial | A block is read with its source span, an edit previews only its section, a self-approval is refused, an external change conflicts, and a scheduled page stays out before its date. | `acc-029-authoring-studio-10`, `acc-029-editorial-workflow-10` | `test/agent-ops/authoring-studio-10.test.ts`, `test/agent-ops/editorial-workflow-10.test.ts` |
| 4. Private content | A public reader never sees the restricted page in navigation, search, `llms.txt`, page JSON, feeds, or the source map; the host denies without leaking metadata; the allowed role gets the variant; Ask Docs filters before retrieval. | `acc-029-private-docs-10` | `test/agent-ops/private-docs-10.test.ts` |
| 5. Least-privilege agents | Two clients negotiate a gateway session, a delegated agent keeps its actor and delegator in audit, a read-only agent is denied propose-edit, an expired credential is refused, and a smaller client gets a named fallback. | `acc-029-agent-gateway-10`, `acc-029-agent-identity-policy-12` | `test/agent-ops/agent-gateway-10.test.ts`, `test/agent-ops/agent-identity-policy-12.test.ts` |
| 6. Multi-repository workflow | The API-change pack runs with three snapshots, the change graph keeps repository order, the SDK runs in a closed sandbox, an outbound command is denied with a receipt, and docs verify only with the dependent patches. | `acc-029-workflow-packs-12`, `acc-029-sandbox-execution-10` | `test/agent-ops/workflow-packs-12.test.ts`, `test/agent-ops/sandbox-execution-10.test.ts` |
| 7. Crash and resume | A crash stops a task mid-verify, a fresh process resumes from the healthy checkpoint, applied steps do not repeat, a corrupt checkpoint is detected, and the receipt matches an uninterrupted run. | `acc-029-durable-tasks-10` | `test/agent-ops/durable-tasks-10.test.ts` |
| 8. Verified proposals | Three related patches build and verify, each proposal carries scope, evidence, and dependencies, a failed SDK behavior blocks the set, and only PR plans are produced, with no merge or publish. | `acc-029-cross-repo-changes-10` | `test/agent-ops/cross-repo-changes-10.test.ts` |
| 9. Offline export and operations | The PDF and offline bundle carry bookmarks, links, fonts, and assets, the public export has no restricted page and repeats byte for byte, and audit shows actor, denial, crash, resume, and receipt without hidden telemetry. | `acc-029-offline-export-10`, `acc-029-audit-observability-8` | `test/agent-ops/offline-export-10.test.ts`, `test/agent-ops/audit-observability-8.test.ts` |

## Recording the run

After the maintainer publishes the exact tarball, record in the release epic:

- the candidate commit, Node version, and tarball SHA-256 from the acceptance summary;
- the result of each stage's acceptance ids from the installed `@velella/mizzen@0.2.9` package;
- the demo recording, snapshots, policy files, and receipts for each stage;
- any stage that fails, with its failing case id, so the epic stays open.

`test/demo-evidence-0.2.9.test.ts` checks this table against the committed ledger and test files, so a renamed or
missing proof fails the checkout.
