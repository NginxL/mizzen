/**
 * The editorial workflow: the lock reader, the state machine, the owner and reviewer policy, and the build's
 * publication decision. Each module is pure except the lock reader, which reads one file.
 */
export {
  EDITORIAL_LOCK_FILE,
  EDITORIAL_STATES,
  EDITORIAL_TRANSITIONS,
  addComment,
  approvalSummary,
  commentStatuses,
  editorialLockPos,
  editorialSnapshot,
  isEditorialState,
  recordApproval,
  replay,
  resolveComment,
  transition,
  validEditorialDate,
} from "./state.ts";
export type {
  EditorialApprovalContext,
  EditorialApprovalSummary,
  EditorialCommentInput,
  EditorialResult,
  EditorialTransitionInput,
} from "./state.ts";
export { readEditorialLock } from "./lock.ts";
export type { EditorialLockResult } from "./lock.ts";
export {
  DEFAULT_EDITORIAL_POLICY,
  editorialPolicyValue,
  editorialScopeFor,
  policyFor,
  resolveEditorialPolicy,
} from "./policy.ts";
export type { EditorialScope } from "./policy.ts";
export { applyEditorial } from "./build.ts";
export type { EditorialBuildInput, EditorialBuildResult } from "./build.ts";
