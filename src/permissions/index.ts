/** The access-policy surface: parse, decide, delegate, resolve writes, redact, and audit. */
export {
  ACCESS_POLICY_VERSION,
  ACCESS_STAGES,
  accessPolicyFingerprint,
  defaultAccessPolicy,
  parseAccessPolicy,
  parseAccessPolicyText,
  readPolicyWithin,
  scopeSize,
} from "./policy.ts";
export {
  anyReferenceMatches,
  byCodePoint,
  destinationMatches,
  destinationOf,
  hostOf,
  isGlob,
  normalizeReference,
  pathMatches,
  referenceMatches,
  referencesWithin,
  sitePathProblem,
} from "./match.ts";
export {
  approvalValid,
  auditOf,
  decideAccess,
  delegatePolicy,
  executeRule,
  namesWithin,
  networkRule,
  readRule,
  requestResource,
  sortAudit,
  writeRule,
  writeScopeWithin,
} from "./evaluate.ts";
export {
  checkTransactionArtifacts,
  checkWriteTarget,
  resolveWriteTarget,
  scopeOfFile,
  type ResolvedWriteTarget,
  type WriteResolution,
  type WriteTargetDecision,
  type WriteTargetRequest,
} from "./write.ts";
export {
  ACCESS_REDACTED,
  fieldIsReadable,
  omissionPlaceholder,
  omitClassifiedFields,
  redactAccessText,
  redactFields,
} from "./redact.ts";
export { ACCESS_CLASSIFICATIONS, classificationAllowed } from "./classification.ts";
export { audiencesOf, pageResource, readablePage } from "./read.ts";
export { denialOf } from "./denial.ts";
export {
  canonicalPolicyDecisionReport,
  portableDecisionOf,
  replayPolicyDecisions,
} from "./decision.ts";
export { decideLocked, policyLockMatches, policyLockOf, sessionMatchesPolicy } from "./lock.ts";
export { ACCESS_OPERATIONS, decideOperation, operationCapability } from "./operation.ts";
export { ACCESS_OPERATION_RISK, ACCESS_RISK_VERSION, operationRisk } from "./risk.ts";
export {
  agentSessionId,
  parseAgentIdentity,
  startAgentSession,
} from "./identity.ts";
export { auditLedger, auditLine } from "./audit.ts";
export { readAccessPolicyFile, type AccessPolicyFileResult } from "./file.ts";
export {
  AccessNetworkError,
  gatedFetch,
  networkDecision,
  type GatedFetch,
  type NetworkGate,
} from "./network.ts";
