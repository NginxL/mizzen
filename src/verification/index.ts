/** The verification surface: plan, claims, evidence, bounded checks, proof, independent verification, and receipt. */
export {
  attestationStatement,
  canonicalChangeAttestation,
  changeEnvelopeSubject,
  parseChangeAttestation,
  signChangeAttestation,
  verificationReceiptSubject,
  verifyChangeAttestation,
} from "./attestation.ts";
export { bindClaims, canComplete, completionOf, verificationVerdict, type ClaimEvidenceInput, type CompletionResult, type VerdictInput } from "./evidence.ts";
export { normalizeExampleOutput, verifyExample, type ExampleVerification, type VerificationExample } from "./examples.ts";
export { planIsComplete, planVerification, type VerificationCheckSpec } from "./plan.ts";
export {
  buildProvenanceStatement,
  canonicalProvenanceStatement,
  createVerificationProof,
  formatVerificationProof,
  MAX_PROOF_BYTES,
  parseVerificationProof,
  PROVENANCE_BUILD_TYPE,
  PROVENANCE_INTEROP_VERSION,
  proofHashMatches,
  proofHashOf,
  proofVersionOf,
  transactionIdOf,
  VerificationError,
  type VerificationProofInput,
} from "./proof.ts";
export {
  canonicalVerificationReceipt,
  createVerificationReceipt,
  readVerificationReceipt,
  verifyReceipt,
  verifyVerificationReceipt,
  VERIFICATION_RECEIPT_VERSION,
  type ReceiptInput,
} from "./receipt.ts";
export {
  compareReferences,
  referenceKey,
  referencesMessage,
  type ReferencePolicy,
  type ReferenceSnapshot,
} from "./references.ts";
export { inputHashOf, reproductionEvidence, type ReproductionInput } from "./reproduce.ts";
export {
  canonicalReleaseEvidencePack,
  createReleaseEvidencePack,
  readReleaseEvidencePack,
  verifyReleaseEvidencePack,
} from "./release-evidence.ts";
export { exampleChecks, type ExampleProofInput } from "../examples/proof.ts";
export { changeOf, scopeAllows, scopeHash, scopeMessage, scopeProof, type ScopeInput } from "./scope.ts";
export {
  createVerifiedDiffShare,
  verifiedDiffShareHtml,
  verifiedDiffShareJson,
  VERIFIED_DIFF_SHARE_VERSION,
} from "../diff/verified-share.ts";
export { independentlyVerify, type IndependentVerifyOptions } from "./verify.ts";
