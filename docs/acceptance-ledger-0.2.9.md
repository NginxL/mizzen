# Acceptance ledger for 0.2.9

Every one of the 190 features in the 0.2.9 plan is shipped; none is deferred, so no feature needs a deferral reason. Each row names the feature issue, its stable acceptance id, and the committed test that exercises it. `npm test` runs every test file below, so a deleted or renamed test fails this checkout. A feature whose test file is missing, or a row whose acceptance id does not belong to its key, fails `test/acceptance-ledger-0.2.9.test.ts`.

`release/scope.json` still holds the 0.2.8 matrix; the maintainer adds these 190 rows with the version bump, after which the release gate in `scripts/acceptance.ts` runs their CLI and MCP cases from the installed tarball and records each result.

| Epic | Features |
| --- | ---: |
| Agent gateway (`agent-gateway`) | 10 |
| Identity and policy (`agent-identity-policy`) | 12 |
| Sandbox execution (`sandbox-execution`) | 10 |
| Durable tasks (`durable-tasks`) | 10 |
| Cross-repository changes (`cross-repo-changes`) | 10 |
| Client compatibility (`client-compatibility`) | 8 |
| Workflow packs (`workflow-packs`) | 12 |
| Scale and reliability (`scale-reliability`) | 10 |
| Audit and observability (`audit-observability`) | 8 |
| Ask docs (`ask-docs`) | 12 |
| API playground (`api-playground`) | 10 |
| Search providers (`search-providers`) | 8 |
| Interactive examples (`interactive-examples`) | 10 |
| Authoring studio (`authoring-studio`) | 10 |
| Editorial workflow (`editorial-workflow`) | 10 |
| Private docs (`private-docs`) | 10 |
| Deploy previews (`deploy-previews`) | 10 |
| External importers (`external-importers`) | 10 |
| Offline export (`offline-export`) | 10 |
| **Total** | **190** |

## Agent gateway — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-agent-gateway-1` Define the gateway session contract | [#1770](https://github.com/velella-sh/mizzen/issues/1770) | `acc-029-agent-gateway-1` | `test/agent-ops/agent-gateway-1.test.ts` | shipped |
| `029-agent-gateway-2` Connect MCP to the gateway session | [#1780](https://github.com/velella-sh/mizzen/issues/1780) | `acc-029-agent-gateway-2` | `test/agent-ops/agent-gateway-2.test.ts` | shipped |
| `029-agent-gateway-3` Support local and explicitly configured transports | [#1781](https://github.com/velella-sh/mizzen/issues/1781) | `acc-029-agent-gateway-3` | `test/agent-ops/agent-gateway-3.test.ts` | shipped |
| `029-agent-gateway-4` Negotiate gateway capabilities | [#1815](https://github.com/velella-sh/mizzen/issues/1815) | `acc-029-agent-gateway-4` | `test/agent-ops/agent-gateway-4.test.ts` | shipped |
| `029-agent-gateway-5` Pin the session snapshot and as-of time | [#1775](https://github.com/velella-sh/mizzen/issues/1775) | `acc-029-agent-gateway-5` | `test/agent-ops/agent-gateway-5.test.ts` | shipped |
| `029-agent-gateway-6` Bound connections and apply backpressure | [#1776](https://github.com/velella-sh/mizzen/issues/1776) | `acc-029-agent-gateway-6` | `test/agent-ops/agent-gateway-6.test.ts` | shipped |
| `029-agent-gateway-7` Bind the session to an authenticated identity | [#1777](https://github.com/velella-sh/mizzen/issues/1777) | `acc-029-agent-gateway-7` | `test/agent-ops/agent-gateway-7.test.ts` | shipped |
| `029-agent-gateway-8` Enforce project isolation in gateway reads | [#1790](https://github.com/velella-sh/mizzen/issues/1790) | `acc-029-agent-gateway-8` | `test/agent-ops/agent-gateway-8.test.ts` | shipped |
| `029-agent-gateway-9` Expose redacted gateway health diagnostics | [#1820](https://github.com/velella-sh/mizzen/issues/1820) | `acc-029-agent-gateway-9` | `test/agent-ops/agent-gateway-9.test.ts` | shipped |
| `029-agent-gateway-10` Verify a gateway session through the installed package | [#1825](https://github.com/velella-sh/mizzen/issues/1825) | `acc-029-agent-gateway-10` | `test/agent-ops/agent-gateway-10.test.ts` | shipped |

## Identity and policy — 12

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-agent-identity-policy-1` Define stable agent identity | [#1771](https://github.com/velella-sh/mizzen/issues/1771) | `acc-029-agent-identity-policy-1` | `test/agent-ops/agent-identity-policy-1.test.ts` | shipped |
| `029-agent-identity-policy-2` Represent delegation from a person or service | [#1778](https://github.com/velella-sh/mizzen/issues/1778) | `acc-029-agent-identity-policy-2` | `test/agent-ops/agent-identity-policy-2.test.ts` | shipped |
| `029-agent-identity-policy-3` Validate expiring and revoked grants | [#1782](https://github.com/velella-sh/mizzen/issues/1782) | `acc-029-agent-identity-policy-3` | `test/agent-ops/agent-identity-policy-3.test.ts` | shipped |
| `029-agent-identity-policy-4` Define least-privilege operation scopes | [#1779](https://github.com/velella-sh/mizzen/issues/1779) | `acc-029-agent-identity-policy-4` | `test/agent-ops/agent-identity-policy-4.test.ts` | shipped |
| `029-agent-identity-policy-5` Constrain policy by path and resource | [#1783](https://github.com/velella-sh/mizzen/issues/1783) | `acc-029-agent-identity-policy-5` | `test/agent-ops/agent-identity-policy-5.test.ts` | shipped |
| `029-agent-identity-policy-6` Constrain tools and command arguments | [#1784](https://github.com/velella-sh/mizzen/issues/1784) | `acc-029-agent-identity-policy-6` | `test/agent-ops/agent-identity-policy-6.test.ts` | shipped |
| `029-agent-identity-policy-7` Enforce data classification in context and output | [#1785](https://github.com/velella-sh/mizzen/issues/1785) | `acc-029-agent-identity-policy-7` | `test/agent-ops/agent-identity-policy-7.test.ts` | shipped |
| `029-agent-identity-policy-8` Classify operation risk consistently | [#1786](https://github.com/velella-sh/mizzen/issues/1786) | `acc-029-agent-identity-policy-8` | `test/agent-ops/agent-identity-policy-8.test.ts` | shipped |
| `029-agent-identity-policy-9` Require snapshot-bound approval for gated actions | [#1791](https://github.com/velella-sh/mizzen/issues/1791) | `acc-029-agent-identity-policy-9` | `test/agent-ops/agent-identity-policy-9.test.ts` | shipped |
| `029-agent-identity-policy-10` Report actionable, redacted policy denials | [#1792](https://github.com/velella-sh/mizzen/issues/1792) | `acc-029-agent-identity-policy-10` | `test/agent-ops/agent-identity-policy-10.test.ts` | shipped |
| `029-agent-identity-policy-11` Lock and replay policy decisions | [#1795](https://github.com/velella-sh/mizzen/issues/1795) | `acc-029-agent-identity-policy-11` | `test/agent-ops/agent-identity-policy-11.test.ts` | shipped |
| `029-agent-identity-policy-12` Verify least privilege and attribution across agents | [#1800](https://github.com/velella-sh/mizzen/issues/1800) | `acc-029-agent-identity-policy-12` | `test/agent-ops/agent-identity-policy-12.test.ts` | shipped |

## Sandbox execution — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-sandbox-execution-1` Define the execution profile contract | [#1772](https://github.com/velella-sh/mizzen/issues/1772) | `acc-029-sandbox-execution-1` | `test/agent-ops/sandbox-execution-1.test.ts` | shipped |
| `029-sandbox-execution-2` Run against an isolated workspace | [#1787](https://github.com/velella-sh/mizzen/issues/1787) | `acc-029-sandbox-execution-2` | `test/agent-ops/sandbox-execution-2.test.ts` | shipped |
| `029-sandbox-execution-3` Enforce workspace filesystem boundaries | [#1793](https://github.com/velella-sh/mizzen/issues/1793) | `acc-029-sandbox-execution-3` | `test/agent-ops/sandbox-execution-3.test.ts` | shipped |
| `029-sandbox-execution-4` Keep sandbox networking closed by default | [#1794](https://github.com/velella-sh/mizzen/issues/1794) | `acc-029-sandbox-execution-4` | `test/agent-ops/sandbox-execution-4.test.ts` | shipped |
| `029-sandbox-execution-5` Restrict the process environment and credentials | [#1796](https://github.com/velella-sh/mizzen/issues/1796) | `acc-029-sandbox-execution-5` | `test/agent-ops/sandbox-execution-5.test.ts` | shipped |
| `029-sandbox-execution-6` Enforce sandbox resource and deadline budgets | [#1797](https://github.com/velella-sh/mizzen/issues/1797) | `acc-029-sandbox-execution-6` | `test/agent-ops/sandbox-execution-6.test.ts` | shipped |
| `029-sandbox-execution-7` Clean up run-owned processes and files | [#1801](https://github.com/velella-sh/mizzen/issues/1801) | `acc-029-sandbox-execution-7` | `test/agent-ops/sandbox-execution-7.test.ts` | shipped |
| `029-sandbox-execution-8` Bound and encode execution output | [#1802](https://github.com/velella-sh/mizzen/issues/1802) | `acc-029-sandbox-execution-8` | `test/agent-ops/sandbox-execution-8.test.ts` | shipped |
| `029-sandbox-execution-9` Record execution receipts and offline replay | [#1804](https://github.com/velella-sh/mizzen/issues/1804) | `acc-029-sandbox-execution-9` | `test/agent-ops/sandbox-execution-9.test.ts` | shipped |
| `029-sandbox-execution-10` Verify containment and resource controls | [#1806](https://github.com/velella-sh/mizzen/issues/1806) | `acc-029-sandbox-execution-10` | `test/agent-ops/sandbox-execution-10.test.ts` | shipped |

## Durable tasks — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-durable-tasks-1` Define versioned durable task state | [#1773](https://github.com/velella-sh/mizzen/issues/1773) | `acc-029-durable-tasks-1` | `test/agent-ops/durable-tasks-1.test.ts` | shipped |
| `029-durable-tasks-2` Write checkpoints atomically | [#1788](https://github.com/velella-sh/mizzen/issues/1788) | `acc-029-durable-tasks-2` | `test/agent-ops/durable-tasks-2.test.ts` | shipped |
| `029-durable-tasks-3` Resume tasks after a process crash | [#1803](https://github.com/velella-sh/mizzen/issues/1803) | `acc-029-durable-tasks-3` | `test/agent-ops/durable-tasks-3.test.ts` | shipped |
| `029-durable-tasks-4` Enforce owned leases on task progress | [#1798](https://github.com/velella-sh/mizzen/issues/1798) | `acc-029-durable-tasks-4` | `test/agent-ops/durable-tasks-4.test.ts` | shipped |
| `029-durable-tasks-5` Use stable idempotency keys for steps and tool calls | [#1799](https://github.com/velella-sh/mizzen/issues/1799) | `acc-029-durable-tasks-5` | `test/agent-ops/durable-tasks-5.test.ts` | shipped |
| `029-durable-tasks-6` Cancel safely at checkpoint boundaries | [#1805](https://github.com/velella-sh/mizzen/issues/1805) | `acc-029-durable-tasks-6` | `test/agent-ops/durable-tasks-6.test.ts` | shipped |
| `029-durable-tasks-7` Make retry and backoff replayable | [#1789](https://github.com/velella-sh/mizzen/issues/1789) | `acc-029-durable-tasks-7` | `test/agent-ops/durable-tasks-7.test.ts` | shipped |
| `029-durable-tasks-8` Migrate prior task state versions | [#1807](https://github.com/velella-sh/mizzen/issues/1807) | `acc-029-durable-tasks-8` | `test/agent-ops/durable-tasks-8.test.ts` | shipped |
| `029-durable-tasks-9` Detect corrupt checkpoints | [#1808](https://github.com/velella-sh/mizzen/issues/1808) | `acc-029-durable-tasks-9` | `test/agent-ops/durable-tasks-9.test.ts` | shipped |
| `029-durable-tasks-10` Verify recovery across crash, disconnect, and retry | [#1810](https://github.com/velella-sh/mizzen/issues/1810) | `acc-029-durable-tasks-10` | `test/agent-ops/durable-tasks-10.test.ts` | shipped |

## Cross-repository changes — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-cross-repo-changes-1` Define the multi-repository change-set manifest | [#1774](https://github.com/velella-sh/mizzen/issues/1774) | `acc-029-cross-repo-changes-1` | `test/agent-ops/cross-repo-changes-1.test.ts` | shipped |
| `029-cross-repo-changes-2` Use stable repository and snapshot identities | [#1809](https://github.com/velella-sh/mizzen/issues/1809) | `acc-029-cross-repo-changes-2` | `test/agent-ops/cross-repo-changes-2.test.ts` | shipped |
| `029-cross-repo-changes-3` Order changes by their dependency graph | [#1811](https://github.com/velella-sh/mizzen/issues/1811) | `acc-029-cross-repo-changes-3` | `test/agent-ops/cross-repo-changes-3.test.ts` | shipped |
| `029-cross-repo-changes-4` Build isolated repository context with evidence links | [#1812](https://github.com/velella-sh/mizzen/issues/1812) | `acc-029-cross-repo-changes-4` | `test/agent-ops/cross-repo-changes-4.test.ts` | shipped |
| `029-cross-repo-changes-5` Prepare atomic proposed transactions per repository | [#1816](https://github.com/velella-sh/mizzen/issues/1816) | `acc-029-cross-repo-changes-5` | `test/agent-ops/cross-repo-changes-5.test.ts` | shipped |
| `029-cross-repo-changes-6` Verify dependent changes together | [#1821](https://github.com/velella-sh/mizzen/issues/1821) | `acc-029-cross-repo-changes-6` | `test/agent-ops/cross-repo-changes-6.test.ts` | shipped |
| `029-cross-repo-changes-7` Generate linked pull request proposal plans | [#1826](https://github.com/velella-sh/mizzen/issues/1826) | `acc-029-cross-repo-changes-7` | `test/agent-ops/cross-repo-changes-7.test.ts` | shipped |
| `029-cross-repo-changes-8` Resume partially failed change sets | [#1830](https://github.com/velella-sh/mizzen/issues/1830) | `acc-029-cross-repo-changes-8` | `test/agent-ops/cross-repo-changes-8.test.ts` | shipped |
| `029-cross-repo-changes-9` Invalidate plans after a base snapshot change | [#1822](https://github.com/velella-sh/mizzen/issues/1822) | `acc-029-cross-repo-changes-9` | `test/agent-ops/cross-repo-changes-9.test.ts` | shipped |
| `029-cross-repo-changes-10` Verify a three-repository API change | [#1835](https://github.com/velella-sh/mizzen/issues/1835) | `acc-029-cross-repo-changes-10` | `test/agent-ops/cross-repo-changes-10.test.ts` | shipped |

## Client compatibility — 8

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-client-compatibility-1` Define the public capability descriptor | [#1813](https://github.com/velella-sh/mizzen/issues/1813) | `acc-029-client-compatibility-1` | `test/agent-ops/client-compatibility-1.test.ts` | shipped |
| `029-client-compatibility-2` Add MCP conformance fixtures | [#1817](https://github.com/velella-sh/mizzen/issues/1817) | `acc-029-client-compatibility-2` | `test/agent-ops/client-compatibility-2.test.ts` | shipped |
| `029-client-compatibility-3` Expose gateway functions through equivalent CLI JSON | [#1818](https://github.com/velella-sh/mizzen/issues/1818) | `acc-029-client-compatibility-3` | `test/agent-ops/client-compatibility-3.test.ts` | shipped |
| `029-client-compatibility-4` Provide explicit fallback for missing capabilities | [#1819](https://github.com/velella-sh/mizzen/issues/1819) | `acc-029-client-compatibility-4` | `test/agent-ops/client-compatibility-4.test.ts` | shipped |
| `029-client-compatibility-5` Version protocol failures | [#1823](https://github.com/velella-sh/mizzen/issues/1823) | `acc-029-client-compatibility-5` | `test/agent-ops/client-compatibility-5.test.ts` | shipped |
| `029-client-compatibility-6` Run client-neutral compatibility harnesses | [#1827](https://github.com/velella-sh/mizzen/issues/1827) | `acc-029-client-compatibility-6` | `test/agent-ops/client-compatibility-6.test.ts` | shipped |
| `029-client-compatibility-7` Negotiate the highest common protocol version | [#1828](https://github.com/velella-sh/mizzen/issues/1828) | `acc-029-client-compatibility-7` | `test/agent-ops/client-compatibility-7.test.ts` | shipped |
| `029-client-compatibility-8` Publish a JSON and Markdown compatibility matrix | [#1831](https://github.com/velella-sh/mizzen/issues/1831) | `acc-029-client-compatibility-8` | `test/agent-ops/client-compatibility-8.test.ts` | shipped |

## Workflow packs — 12

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-workflow-packs-1` Define the versioned workflow pack manifest | [#1814](https://github.com/velella-sh/mizzen/issues/1814) | `acc-029-workflow-packs-1` | `test/agent-ops/workflow-packs-1.test.ts` | shipped |
| `029-workflow-packs-2` Verify pack integrity and source provenance | [#1824](https://github.com/velella-sh/mizzen/issues/1824) | `acc-029-workflow-packs-2` | `test/agent-ops/workflow-packs-2.test.ts` | shipped |
| `029-workflow-packs-3` Validate workflow parameters before execution | [#1829](https://github.com/velella-sh/mizzen/issues/1829) | `acc-029-workflow-packs-3` | `test/agent-ops/workflow-packs-3.test.ts` | shipped |
| `029-workflow-packs-4` Checkpoint workflow steps | [#1832](https://github.com/velella-sh/mizzen/issues/1832) | `acc-029-workflow-packs-4` | `test/agent-ops/workflow-packs-4.test.ts` | shipped |
| `029-workflow-packs-5` Require workflow evidence and acceptance checks | [#1836](https://github.com/velella-sh/mizzen/issues/1836) | `acc-029-workflow-packs-5` | `test/agent-ops/workflow-packs-5.test.ts` | shipped |
| `029-workflow-packs-6` Add a verified API-change workflow | [#1840](https://github.com/velella-sh/mizzen/issues/1840) | `acc-029-workflow-packs-6` | `test/agent-ops/workflow-packs-6.test.ts` | shipped |
| `029-workflow-packs-7` Add a documentation migration workflow | [#1958](https://github.com/velella-sh/mizzen/issues/1958) | `acc-029-workflow-packs-7` | `test/agent-ops/workflow-packs-7.test.ts` | shipped |
| `029-workflow-packs-8` Add a redacted incident documentation workflow | [#1841](https://github.com/velella-sh/mizzen/issues/1841) | `acc-029-workflow-packs-8` | `test/agent-ops/workflow-packs-8.test.ts` | shipped |
| `029-workflow-packs-9` Add a release preparation workflow | [#1842](https://github.com/velella-sh/mizzen/issues/1842) | `acc-029-workflow-packs-9` | `test/agent-ops/workflow-packs-9.test.ts` | shipped |
| `029-workflow-packs-10` Support consumer-defined workflow packs | [#1833](https://github.com/velella-sh/mizzen/issues/1833) | `acc-029-workflow-packs-10` | `test/agent-ops/workflow-packs-10.test.ts` | shipped |
| `029-workflow-packs-11` Discover installed local packs deterministically | [#1834](https://github.com/velella-sh/mizzen/issues/1834) | `acc-029-workflow-packs-11` | `test/agent-ops/workflow-packs-11.test.ts` | shipped |
| `029-workflow-packs-12` Verify a custom pack with crash, resume, and replay | [#1843](https://github.com/velella-sh/mizzen/issues/1843) | `acc-029-workflow-packs-12` | `test/agent-ops/workflow-packs-12.test.ts` | shipped |

## Scale and reliability — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-scale-reliability-1` Define performance corpora and budgets | [#1837](https://github.com/velella-sh/mizzen/issues/1837) | `acc-029-scale-reliability-1` | `test/agent-ops/scale-reliability-1.test.ts` | shipped |
| `029-scale-reliability-2` Update the gateway graph incrementally | [#1844](https://github.com/velella-sh/mizzen/issues/1844) | `acc-029-scale-reliability-2` | `test/agent-ops/scale-reliability-2.test.ts` | shipped |
| `029-scale-reliability-3` Schedule concurrent sessions fairly | [#1845](https://github.com/velella-sh/mizzen/issues/1845) | `acc-029-scale-reliability-3` | `test/agent-ops/scale-reliability-3.test.ts` | shipped |
| `029-scale-reliability-4` Apply quotas per identity and project | [#1846](https://github.com/velella-sh/mizzen/issues/1846) | `acc-029-scale-reliability-4` | `test/agent-ops/scale-reliability-4.test.ts` | shipped |
| `029-scale-reliability-5` Include policy and snapshot in cache keys | [#1847](https://github.com/velella-sh/mizzen/issues/1847) | `acc-029-scale-reliability-5` | `test/agent-ops/scale-reliability-5.test.ts` | shipped |
| `029-scale-reliability-6` Bound memory for large multi-repository packs | [#1848](https://github.com/velella-sh/mizzen/issues/1848) | `acc-029-scale-reliability-6` | `test/agent-ops/scale-reliability-6.test.ts` | shipped |
| `029-scale-reliability-7` Exercise seeded recovery faults in durable paths | [#1849](https://github.com/velella-sh/mizzen/issues/1849) | `acc-029-scale-reliability-7` | `test/agent-ops/scale-reliability-7.test.ts` | shipped |
| `029-scale-reliability-8` Back up lockfiles during migrations | [#1850](https://github.com/velella-sh/mizzen/issues/1850) | `acc-029-scale-reliability-8` | `test/agent-ops/scale-reliability-8.test.ts` | shipped |
| `029-scale-reliability-9` Expose a safe degraded mode | [#1851](https://github.com/velella-sh/mizzen/issues/1851) | `acc-029-scale-reliability-9` | `test/agent-ops/scale-reliability-9.test.ts` | shipped |
| `029-scale-reliability-10` Report performance and regression results | [#1855](https://github.com/velella-sh/mizzen/issues/1855) | `acc-029-scale-reliability-10` | `test/agent-ops/scale-reliability-10.test.ts` | shipped |

## Audit and observability — 8

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-audit-observability-1` Define the public audit event schema | [#1838](https://github.com/velella-sh/mizzen/issues/1838) | `acc-029-audit-observability-1` | `test/agent-ops/audit-observability-1.test.ts` | shipped |
| `029-audit-observability-2` Link operations to the correct task and identity | [#1852](https://github.com/velella-sh/mizzen/issues/1852) | `acc-029-audit-observability-2` | `test/agent-ops/audit-observability-2.test.ts` | shipped |
| `029-audit-observability-3` Query audit events as JSON and Markdown | [#1856](https://github.com/velella-sh/mizzen/issues/1856) | `acc-029-audit-observability-3` | `test/agent-ops/audit-observability-3.test.ts` | shipped |
| `029-audit-observability-4` Provide opt-in OpenTelemetry export | [#1857](https://github.com/velella-sh/mizzen/issues/1857) | `acc-029-audit-observability-4` | `test/agent-ops/audit-observability-4.test.ts` | shipped |
| `029-audit-observability-5` Record duration and resource use by task | [#1858](https://github.com/velella-sh/mizzen/issues/1858) | `acc-029-audit-observability-5` | `test/agent-ops/audit-observability-5.test.ts` | shipped |
| `029-audit-observability-6` Apply audit redaction and retention at export | [#1853](https://github.com/velella-sh/mizzen/issues/1853) | `acc-029-audit-observability-6` | `test/agent-ops/audit-observability-6.test.ts` | shipped |
| `029-audit-observability-7` Report local alerts for policy and budget failures | [#1860](https://github.com/velella-sh/mizzen/issues/1860) | `acc-029-audit-observability-7` | `test/agent-ops/audit-observability-7.test.ts` | shipped |
| `029-audit-observability-8` Verify audit integrity and public privacy | [#1865](https://github.com/velella-sh/mizzen/issues/1865) | `acc-029-audit-observability-8` | `test/agent-ops/audit-observability-8.test.ts` | shipped |

## Ask docs — 12

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-ask-docs-1` Define the external answer provider contract | [#1862](https://github.com/velella-sh/mizzen/issues/1862) | `acc-029-ask-docs-1` | `test/agent-ops/ask-docs-1.test.ts` | shipped |
| `029-ask-docs-2` Index retrievable evidence from the built snapshot | [#1866](https://github.com/velella-sh/mizzen/issues/1866) | `acc-029-ask-docs-2` | `test/agent-ops/ask-docs-2.test.ts` | shipped |
| `029-ask-docs-3` Expose the public question and answer interface | [#1870](https://github.com/velella-sh/mizzen/issues/1870) | `acc-029-ask-docs-3` | `test/agent-ops/ask-docs-3.test.ts` | shipped |
| `029-ask-docs-4` Validate citations at block-level source spans | [#1875](https://github.com/velella-sh/mizzen/issues/1875) | `acc-029-ask-docs-4` | `test/agent-ops/ask-docs-4.test.ts` | shipped |
| `029-ask-docs-5` Return an explicit unknown when evidence is insufficient | [#1880](https://github.com/velella-sh/mizzen/issues/1880) | `acc-029-ask-docs-5` | `test/agent-ops/ask-docs-5.test.ts` | shipped |
| `029-ask-docs-6` Bound conversation context and pin it to the version | [#1885](https://github.com/velella-sh/mizzen/issues/1885) | `acc-029-ask-docs-6` | `test/agent-ops/ask-docs-6.test.ts` | shipped |
| `029-ask-docs-7` Filter retrieval for visibility before provider calls | [#1900](https://github.com/velella-sh/mizzen/issues/1900) | `acc-029-ask-docs-7` | `test/agent-ops/ask-docs-7.test.ts` | shipped |
| `029-ask-docs-8` Redact sensitive inputs and opt into logging | [#1905](https://github.com/velella-sh/mizzen/issues/1905) | `acc-029-ask-docs-8` | `test/agent-ops/ask-docs-8.test.ts` | shipped |
| `029-ask-docs-9` Evaluate answers and citations offline | [#1906](https://github.com/velella-sh/mizzen/issues/1906) | `acc-029-ask-docs-9` | `test/agent-ops/ask-docs-9.test.ts` | shipped |
| `029-ask-docs-10` Map answer outcomes to consent-based feedback | [#1910](https://github.com/velella-sh/mizzen/issues/1910) | `acc-029-ask-docs-10` | `test/agent-ops/ask-docs-10.test.ts` | shipped |
| `029-ask-docs-11` Define streaming renderer states and citation actions | [#1911](https://github.com/velella-sh/mizzen/issues/1911) | `acc-029-ask-docs-11` | `test/agent-ops/ask-docs-11.test.ts` | shipped |
| `029-ask-docs-12` Verify Ask Docs with a fake provider | [#1915](https://github.com/velella-sh/mizzen/issues/1915) | `acc-029-ask-docs-12` | `test/agent-ops/ask-docs-12.test.ts` | shipped |

## API playground — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-api-playground-1` Expose a versioned playground operation view | [#1863](https://github.com/velella-sh/mizzen/issues/1863) | `acc-029-api-playground-1` | `test/agent-ops/api-playground-1.test.ts` | shipped |
| `029-api-playground-2` Build and validate request inputs | [#1867](https://github.com/velella-sh/mizzen/issues/1867) | `acc-029-api-playground-2` | `test/agent-ops/api-playground-2.test.ts` | shipped |
| `029-api-playground-3` Resolve configured servers and environment variables | [#1871](https://github.com/velella-sh/mizzen/issues/1871) | `acc-029-api-playground-3` | `test/agent-ops/api-playground-3.test.ts` | shipped |
| `029-api-playground-4` Expose security descriptors without storing secrets | [#1868](https://github.com/velella-sh/mizzen/issues/1868) | `acc-029-api-playground-4` | `test/agent-ops/api-playground-4.test.ts` | shipped |
| `029-api-playground-5` Generate request code samples from placeholders | [#1872](https://github.com/velella-sh/mizzen/issues/1872) | `acc-029-api-playground-5` | `test/agent-ops/api-playground-5.test.ts` | shipped |
| `029-api-playground-6` Execute an explicit request through the host adapter | [#1876](https://github.com/velella-sh/mizzen/issues/1876) | `acc-029-api-playground-6` | `test/agent-ops/api-playground-6.test.ts` | shipped |
| `029-api-playground-7` Classify CORS, network, and response-schema failures | [#1881](https://github.com/velella-sh/mizzen/issues/1881) | `acc-029-api-playground-7` | `test/agent-ops/api-playground-7.test.ts` | shipped |
| `029-api-playground-8` Match responses to OpenAPI status and media type | [#1886](https://github.com/velella-sh/mizzen/issues/1886) | `acc-029-api-playground-8` | `test/agent-ops/api-playground-8.test.ts` | shipped |
| `029-api-playground-9` Expose accessible playground form and result states | [#1890](https://github.com/velella-sh/mizzen/issues/1890) | `acc-029-api-playground-9` | `test/agent-ops/api-playground-9.test.ts` | shipped |
| `029-api-playground-10` Verify a request-to-response playground flow | [#1895](https://github.com/velella-sh/mizzen/issues/1895) | `acc-029-api-playground-10` | `test/agent-ops/api-playground-10.test.ts` | shipped |

## Search providers — 8

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-search-providers-1` Define a provider-neutral search index | [#1864](https://github.com/velella-sh/mizzen/issues/1864) | `acc-029-search-providers-1` | `test/agent-ops/search-providers-1.test.ts` | shipped |
| `029-search-providers-2` Adapt explicit search sync to Algolia | [#1907](https://github.com/velella-sh/mizzen/issues/1907) | `acc-029-search-providers-2` | `test/agent-ops/search-providers-2.test.ts` | shipped |
| `029-search-providers-3` Adapt explicit search sync to Typesense | [#1908](https://github.com/velella-sh/mizzen/issues/1908) | `acc-029-search-providers-3` | `test/agent-ops/search-providers-3.test.ts` | shipped |
| `029-search-providers-4` Adapt explicit search sync to Meilisearch | [#1909](https://github.com/velella-sh/mizzen/issues/1909) | `acc-029-search-providers-4` | `test/agent-ops/search-providers-4.test.ts` | shipped |
| `029-search-providers-5` Compute incremental additions, changes, and deletions | [#1869](https://github.com/velella-sh/mizzen/issues/1869) | `acc-029-search-providers-5` | `test/agent-ops/search-providers-5.test.ts` | shipped |
| `029-search-providers-6` Validate credentials and visibility before indexing | [#1901](https://github.com/velella-sh/mizzen/issues/1901) | `acc-029-search-providers-6` | `test/agent-ops/search-providers-6.test.ts` | shipped |
| `029-search-providers-7` Record retryable sync receipts and query verification | [#1912](https://github.com/velella-sh/mizzen/issues/1912) | `acc-029-search-providers-7` | `test/agent-ops/search-providers-7.test.ts` | shipped |
| `029-search-providers-8` Verify provider adapters and offline Pagefind fallback | [#1916](https://github.com/velella-sh/mizzen/issues/1916) | `acc-029-search-providers-8` | `test/agent-ops/search-providers-8.test.ts` | shipped |

## Interactive examples — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-interactive-examples-1` Define the runnable example contract | [#1873](https://github.com/velella-sh/mizzen/issues/1873) | `acc-029-interactive-examples-1` | `test/agent-ops/interactive-examples-1.test.ts` | shipped |
| `029-interactive-examples-2` Generate a StackBlitz manifest | [#1882](https://github.com/velella-sh/mizzen/issues/1882) | `acc-029-interactive-examples-2` | `test/agent-ops/interactive-examples-2.test.ts` | shipped |
| `029-interactive-examples-3` Generate a CodeSandbox manifest | [#1883](https://github.com/velella-sh/mizzen/issues/1883) | `acc-029-interactive-examples-3` | `test/agent-ops/interactive-examples-3.test.ts` | shipped |
| `029-interactive-examples-4` Connect the local example runner to sandbox receipts | [#1884](https://github.com/velella-sh/mizzen/issues/1884) | `acc-029-interactive-examples-4` | `test/agent-ops/interactive-examples-4.test.ts` | shipped |
| `029-interactive-examples-5` Lock example dependencies and runtime versions | [#1877](https://github.com/velella-sh/mizzen/issues/1877) | `acc-029-interactive-examples-5` | `test/agent-ops/interactive-examples-5.test.ts` | shipped |
| `029-interactive-examples-6` Publish allowed example files and assets | [#1878](https://github.com/velella-sh/mizzen/issues/1878) | `acc-029-interactive-examples-6` | `test/agent-ops/interactive-examples-6.test.ts` | shipped |
| `029-interactive-examples-7` Keep manifests and embeds reproducible offline | [#1887](https://github.com/velella-sh/mizzen/issues/1887) | `acc-029-interactive-examples-7` | `test/agent-ops/interactive-examples-7.test.ts` | shipped |
| `029-interactive-examples-8` Expose renderer states and positioned runtime errors | [#1888](https://github.com/velella-sh/mizzen/issues/1888) | `acc-029-interactive-examples-8` | `test/agent-ops/interactive-examples-8.test.ts` | shipped |
| `029-interactive-examples-9` Support a readable and accessible example fallback | [#1891](https://github.com/velella-sh/mizzen/issues/1891) | `acc-029-interactive-examples-9` | `test/agent-ops/interactive-examples-9.test.ts` | shipped |
| `029-interactive-examples-10` Verify two embed formats and the local runner | [#1896](https://github.com/velella-sh/mizzen/issues/1896) | `acc-029-interactive-examples-10` | `test/agent-ops/interactive-examples-10.test.ts` | shipped |

## Authoring studio — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-authoring-studio-1` Define the local authoring session contract | [#1874](https://github.com/velella-sh/mizzen/issues/1874) | `acc-029-authoring-studio-1` | `test/agent-ops/authoring-studio-1.test.ts` | shipped |
| `029-authoring-studio-2` List permitted pages, collections, and assets | [#1879](https://github.com/velella-sh/mizzen/issues/1879) | `acc-029-authoring-studio-2` | `test/agent-ops/authoring-studio-2.test.ts` | shipped |
| `029-authoring-studio-3` Read a block and its exact source span | [#1889](https://github.com/velella-sh/mizzen/issues/1889) | `acc-029-authoring-studio-3` | `test/agent-ops/authoring-studio-3.test.ts` | shipped |
| `029-authoring-studio-4` Edit the selected source span without reformatting | [#1897](https://github.com/velella-sh/mizzen/issues/1897) | `acc-029-authoring-studio-4` | `test/agent-ops/authoring-studio-4.test.ts` | shipped |
| `029-authoring-studio-5` Validate front matter edits with the existing schema | [#1892](https://github.com/velella-sh/mizzen/issues/1892) | `acc-029-authoring-studio-5` | `test/agent-ops/authoring-studio-5.test.ts` | shipped |
| `029-authoring-studio-6` Validate and add assets within permitted roots | [#1893](https://github.com/velella-sh/mizzen/issues/1893) | `acc-029-authoring-studio-6` | `test/agent-ops/authoring-studio-6.test.ts` | shipped |
| `029-authoring-studio-7` Serve incremental preview and page diffs | [#1902](https://github.com/velella-sh/mizzen/issues/1902) | `acc-029-authoring-studio-7` | `test/agent-ops/authoring-studio-7.test.ts` | shipped |
| `029-authoring-studio-8` Detect external changes before saving | [#1894](https://github.com/velella-sh/mizzen/issues/1894) | `acc-029-authoring-studio-8` | `test/agent-ops/authoring-studio-8.test.ts` | shipped |
| `029-authoring-studio-9` Enforce policy and audit local authoring operations | [#1903](https://github.com/velella-sh/mizzen/issues/1903) | `acc-029-authoring-studio-9` | `test/agent-ops/authoring-studio-9.test.ts` | shipped |
| `029-authoring-studio-10` Verify local read, edit, and preview through the public API | [#1913](https://github.com/velella-sh/mizzen/issues/1913) | `acc-029-authoring-studio-10` | `test/agent-ops/authoring-studio-10.test.ts` | shipped |

## Editorial workflow — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-editorial-workflow-1` Define editorial states and transitions | [#1898](https://github.com/velella-sh/mizzen/issues/1898) | `acc-029-editorial-workflow-1` | `test/agent-ops/editorial-workflow-1.test.ts` | shipped |
| `029-editorial-workflow-2` Resolve content owners and required reviewers | [#1904](https://github.com/velella-sh/mizzen/issues/1904) | `acc-029-editorial-workflow-2` | `test/agent-ops/editorial-workflow-2.test.ts` | shipped |
| `029-editorial-workflow-3` Attach review comments to source blocks | [#1914](https://github.com/velella-sh/mizzen/issues/1914) | `acc-029-editorial-workflow-3` | `test/agent-ops/editorial-workflow-3.test.ts` | shipped |
| `029-editorial-workflow-4` Enforce role and scope requirements for approval | [#1917](https://github.com/velella-sh/mizzen/issues/1917) | `acc-029-editorial-workflow-4` | `test/agent-ops/editorial-workflow-4.test.ts` | shipped |
| `029-editorial-workflow-5` Include scheduled content at the locked as-of time | [#1920](https://github.com/velella-sh/mizzen/issues/1920) | `acc-029-editorial-workflow-5` | `test/agent-ops/editorial-workflow-5.test.ts` | shipped |
| `029-editorial-workflow-6` Remove expired content with an explicit destination | [#1925](https://github.com/velella-sh/mizzen/issues/1925) | `acc-029-editorial-workflow-6` | `test/agent-ops/editorial-workflow-6.test.ts` | shipped |
| `029-editorial-workflow-7` Expose filtered editorial queue data | [#1921](https://github.com/velella-sh/mizzen/issues/1921) | `acc-029-editorial-workflow-7` | `test/agent-ops/editorial-workflow-7.test.ts` | shipped |
| `029-editorial-workflow-8` Preview draft and scheduled content in an authorized build | [#1926](https://github.com/velella-sh/mizzen/issues/1926) | `acc-029-editorial-workflow-8` | `test/agent-ops/editorial-workflow-8.test.ts` | shipped |
| `029-editorial-workflow-9` Record and replay editorial transitions | [#1927](https://github.com/velella-sh/mizzen/issues/1927) | `acc-029-editorial-workflow-9` | `test/agent-ops/editorial-workflow-9.test.ts` | shipped |
| `029-editorial-workflow-10` Verify the editorial lifecycle through the installed package | [#1930](https://github.com/velella-sh/mizzen/issues/1930) | `acc-029-editorial-workflow-10` | `test/agent-ops/editorial-workflow-10.test.ts` | shipped |

## Private docs — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-private-docs-1` Define visibility and audience inheritance | [#1899](https://github.com/velella-sh/mizzen/issues/1899) | `acc-029-private-docs-1` | `test/agent-ops/private-docs-1.test.ts` | shipped |
| `029-private-docs-2` Publish a versioned access manifest | [#1918](https://github.com/velella-sh/mizzen/issues/1918) | `acc-029-private-docs-2` | `test/agent-ops/private-docs-2.test.ts` | shipped |
| `029-private-docs-3` Build authorized audience output variants | [#1922](https://github.com/velella-sh/mizzen/issues/1922) | `acc-029-private-docs-3` | `test/agent-ops/private-docs-3.test.ts` | shipped |
| `029-private-docs-4` Filter navigation, search, and related content by audience | [#1928](https://github.com/velella-sh/mizzen/issues/1928) | `acc-029-private-docs-4` | `test/agent-ops/private-docs-4.test.ts` | shipped |
| `029-private-docs-5` Filter machine-facing artifacts by audience | [#1929](https://github.com/velella-sh/mizzen/issues/1929) | `acc-029-private-docs-5` | `test/agent-ops/private-docs-5.test.ts` | shipped |
| `029-private-docs-6` Connect host-authenticated identities to the access map | [#1923](https://github.com/velella-sh/mizzen/issues/1923) | `acc-029-private-docs-6` | `test/agent-ops/private-docs-6.test.ts` | shipped |
| `029-private-docs-7` Define safe access-denied responses | [#1931](https://github.com/velella-sh/mizzen/issues/1931) | `acc-029-private-docs-7` | `test/agent-ops/private-docs-7.test.ts` | shipped |
| `029-private-docs-8` Prevent private variants from being cached as public | [#1932](https://github.com/velella-sh/mizzen/issues/1932) | `acc-029-private-docs-8` | `test/agent-ops/private-docs-8.test.ts` | shipped |
| `029-private-docs-9` Recheck preview visibility and revoked access | [#1935](https://github.com/velella-sh/mizzen/issues/1935) | `acc-029-private-docs-9` | `test/agent-ops/private-docs-9.test.ts` | shipped |
| `029-private-docs-10` Verify end-to-end audience isolation | [#1940](https://github.com/velella-sh/mizzen/issues/1940) | `acc-029-private-docs-10` | `test/agent-ops/private-docs-10.test.ts` | shipped |

## Deploy previews — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-deploy-previews-1` Define the public deploy manifest | [#1919](https://github.com/velella-sh/mizzen/issues/1919) | `acc-029-deploy-previews-1` | `test/agent-ops/deploy-previews-1.test.ts` | shipped |
| `029-deploy-previews-2` Define the consumer-host adapter | [#1924](https://github.com/velella-sh/mizzen/issues/1924) | `acc-029-deploy-previews-2` | `test/agent-ops/deploy-previews-2.test.ts` | shipped |
| `029-deploy-previews-3` Map the manifest to GitHub Pages | [#1933](https://github.com/velella-sh/mizzen/issues/1933) | `acc-029-deploy-previews-3` | `test/agent-ops/deploy-previews-3.test.ts` | shipped |
| `029-deploy-previews-4` Map and verify Netlify previews | [#1934](https://github.com/velella-sh/mizzen/issues/1934) | `acc-029-deploy-previews-4` | `test/agent-ops/deploy-previews-4.test.ts` | shipped |
| `029-deploy-previews-5` Map deployment targets and aliases for Vercel | [#1936](https://github.com/velella-sh/mizzen/issues/1936) | `acc-029-deploy-previews-5` | `test/agent-ops/deploy-previews-5.test.ts` | shipped |
| `029-deploy-previews-6` Map Cloudflare Pages deployment routes | [#1937](https://github.com/velella-sh/mizzen/issues/1937) | `acc-029-deploy-previews-6` | `test/agent-ops/deploy-previews-6.test.ts` | shipped |
| `029-deploy-previews-7` Record authoritative preview URLs and snapshots | [#1938](https://github.com/velella-sh/mizzen/issues/1938) | `acc-029-deploy-previews-7` | `test/agent-ops/deploy-previews-7.test.ts` | shipped |
| `029-deploy-previews-8` Generate preview text for pull request review | [#1941](https://github.com/velella-sh/mizzen/issues/1941) | `acc-029-deploy-previews-8` | `test/agent-ops/deploy-previews-8.test.ts` | shipped |
| `029-deploy-previews-9` Roll back or delete an approved preview safely | [#1942](https://github.com/velella-sh/mizzen/issues/1942) | `acc-029-deploy-previews-9` | `test/agent-ops/deploy-previews-9.test.ts` | shipped |
| `029-deploy-previews-10` Verify host adapters through the installed package | [#1946](https://github.com/velella-sh/mizzen/issues/1946) | `acc-029-deploy-previews-10` | `test/agent-ops/deploy-previews-10.test.ts` | shipped |

## External importers — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-external-importers-1` Define the locked external source bundle | [#1939](https://github.com/velella-sh/mizzen/issues/1939) | `acc-029-external-importers-1` | `test/agent-ops/external-importers-1.test.ts` | shipped |
| `029-external-importers-2` Import Notion export pages and blocks | [#1943](https://github.com/velella-sh/mizzen/issues/1943) | `acc-029-external-importers-2` | `test/agent-ops/external-importers-2.test.ts` | shipped |
| `029-external-importers-3` Import Confluence spaces and pages | [#1944](https://github.com/velella-sh/mizzen/issues/1944) | `acc-029-external-importers-3` | `test/agent-ops/external-importers-3.test.ts` | shipped |
| `029-external-importers-4` Import GitBook export navigation and variants | [#1947](https://github.com/velella-sh/mizzen/issues/1947) | `acc-029-external-importers-4` | `test/agent-ops/external-importers-4.test.ts` | shipped |
| `029-external-importers-5` Import ReadMe pages and API reference data | [#1948](https://github.com/velella-sh/mizzen/issues/1948) | `acc-029-external-importers-5` | `test/agent-ops/external-importers-5.test.ts` | shipped |
| `029-external-importers-6` Preserve permitted media and asset references | [#1949](https://github.com/velella-sh/mizzen/issues/1949) | `acc-029-external-importers-6` | `test/agent-ops/external-importers-6.test.ts` | shipped |
| `029-external-importers-7` Preserve internal links and anchors | [#1951](https://github.com/velella-sh/mizzen/issues/1951) | `acc-029-external-importers-7` | `test/agent-ops/external-importers-7.test.ts` | shipped |
| `029-external-importers-8` Map source permissions to conservative visibility | [#1952](https://github.com/velella-sh/mizzen/issues/1952) | `acc-029-external-importers-8` | `test/agent-ops/external-importers-8.test.ts` | shipped |
| `029-external-importers-9` Connect external migrations to the shared accuracy report | [#1954](https://github.com/velella-sh/mizzen/issues/1954) | `acc-029-external-importers-9` | `test/agent-ops/external-importers-9.test.ts` | shipped |
| `029-external-importers-10` Verify all four imports offline and reproducibly | [#1959](https://github.com/velella-sh/mizzen/issues/1959) | `acc-029-external-importers-10` | `test/agent-ops/external-importers-10.test.ts` | shipped |

## Offline export — 10

| Feature | Issue | Acceptance id | Test | Status |
| --- | --- | --- | --- | --- |
| `029-offline-export-1` Define the snapshot-bound export manifest | [#1953](https://github.com/velella-sh/mizzen/issues/1953) | `acc-029-offline-export-1` | `test/agent-ops/offline-export-1.test.ts` | shipped |
| `029-offline-export-2` Build print-ready HTML from the ordered document | [#1955](https://github.com/velella-sh/mizzen/issues/1955) | `acc-029-offline-export-2` | `test/agent-ops/offline-export-2.test.ts` | shipped |
| `029-offline-export-3` Render PDF from verified, pinned HTML | [#1960](https://github.com/velella-sh/mizzen/issues/1960) | `acc-029-offline-export-3` | `test/agent-ops/offline-export-3.test.ts` | shipped |
| `029-offline-export-4` Add stable bookmarks and document metadata | [#1956](https://github.com/velella-sh/mizzen/issues/1956) | `acc-029-offline-export-4` | `test/agent-ops/offline-export-4.test.ts` | shipped |
| `029-offline-export-5` Preserve internal and external offline links | [#1961](https://github.com/velella-sh/mizzen/issues/1961) | `acc-029-offline-export-5` | `test/agent-ops/offline-export-5.test.ts` | shipped |
| `029-offline-export-6` Embed authorized assets and fonts offline | [#1957](https://github.com/velella-sh/mizzen/issues/1957) | `acc-029-offline-export-6` | `test/agent-ops/offline-export-6.test.ts` | shipped |
| `029-offline-export-7` Build a reproducible offline HTML folder or archive | [#1962](https://github.com/velella-sh/mizzen/issues/1962) | `acc-029-offline-export-7` | `test/agent-ops/offline-export-7.test.ts` | shipped |
| `029-offline-export-8` Include local search and a static navigation fallback | [#1963](https://github.com/velella-sh/mizzen/issues/1963) | `acc-029-offline-export-8` | `test/agent-ops/offline-export-8.test.ts` | shipped |
| `029-offline-export-9` Bound export resources and report partial failures | [#1964](https://github.com/velella-sh/mizzen/issues/1964) | `acc-029-offline-export-9` | `test/agent-ops/offline-export-9.test.ts` | shipped |
| `029-offline-export-10` Verify PDF and HTML bundles from the installed package | [#1965](https://github.com/velella-sh/mizzen/issues/1965) | `acc-029-offline-export-10` | `test/agent-ops/offline-export-10.test.ts` | shipped |
