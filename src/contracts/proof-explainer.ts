/**
 * The Public Proof Explainer (#1665, #1670, #1672): the shareable explanation of what a versioned
 * verification receipt proves, what it does not, and what the author still does not know.
 *
 * An assertion names one human sentence and, optionally, the receipt check that backs it. The
 * explainer derives each status from the receipt the reader supplied: a passed check proves, a
 * failed check fails, a skipped or unrun check is unexecuted, and a check the receipt does not
 * record is missing. A receipt that does not read and hash to its own id backs nothing, so no
 * explanation is built over it. A limitation is explicit: it is never resolved by absence, and it
 * is never widened into a claim.
 *
 * Only assertion and limitation ids named in `public` are rendered. A withheld statement reaches
 * neither the JSON nor the Markdown, and its existence survives only as a count.
 */
import type { VerificationReceiptCheckStatus, VerificationReceiptKind } from "./verification.ts";

/** The Proof Explainer format this release writes. Only 1 exists. */
export type ProofExplainerVersion = 1;

/** How one assertion stands. Only `proved` rests on a passed receipt check. */
export type ProofExplainerClaimStatus = "proved" | "failed" | "missing" | "unexecuted";

/** One assertion the receipt is expected to back, as the author writes it. */
export interface ProofExplainerAssertionInput {
  /** Stable id, unique across the assertions and limitations. */
  readonly id: string;
  /** The claim in one sentence, published only when the id is in `public`. */
  readonly statement: string;
  /** The receipt check id that backs it; absent leaves the claim `missing`. */
  readonly check?: string;
}

/** One limitation the author states. It is never derived, and no evidence closes it silently. */
export interface ProofExplainerLimitationInput {
  /** Stable id, unique across the assertions and limitations. */
  readonly id: string;
  /** The limitation in one sentence, published only when the id is in `public`. */
  readonly statement: string;
  /** What would settle it, in the author's words. */
  readonly needs?: string;
}

/** The untrusted input a caller passes to `createProofExplainer`. */
export interface ProofExplainerInput {
  readonly version: ProofExplainerVersion;
  /** The versioned receipt the claims cite; it must read and hash to its own id. */
  readonly receipt: unknown;
  /** The assertion and limitation ids a public explanation may name. */
  readonly public: readonly string[];
  /** Every assertion, in any order. */
  readonly assertions: readonly ProofExplainerAssertionInput[];
  /** Every explicit limitation, in any order. */
  readonly limitations: readonly ProofExplainerLimitationInput[];
}

/** The receipt identity and check totals the explanation cites. */
export interface ProofExplainerReceipt {
  /** The receipt id, a lowercase SHA-256. */
  readonly id: string;
  /** What the receipt attests, from its subject; no path or proof reference is copied. */
  readonly subject: {
    readonly kind: VerificationReceiptKind;
    readonly id: string;
    readonly snapshot: string;
  };
  /** How many recorded checks passed, out of every recorded check. */
  readonly checks: {
    readonly passed: number;
    readonly total: number;
  };
}

/** One public assertion and the receipt evidence that settles it. */
export interface ProofExplainerClaim {
  readonly id: string;
  readonly statement: string;
  readonly status: ProofExplainerClaimStatus;
  /** The check id the assertion names, when it names one. */
  readonly check?: string;
  /** What the receipt records for that check; absent when the receipt records none. */
  readonly observed?: VerificationReceiptCheckStatus;
  /** Why the claim has this status, in one fixed sentence. */
  readonly reason: string;
}

/** One public limitation, kept as the author stated it. */
export interface ProofExplainerLimitation {
  readonly id: string;
  readonly statement: string;
  /** What would settle it, when the author named it. */
  readonly needs?: string;
}

/** The public totals; every claim count covers the public claims only. */
export interface ProofExplainerCounts {
  readonly claims: number;
  readonly proved: number;
  readonly failed: number;
  readonly missing: number;
  readonly unexecuted: number;
  readonly limitations: number;
  readonly withheldClaims: number;
  readonly withheldLimitations: number;
}

/** The machine-readable explanation, written by `proofExplainerJson` and `proofExplainerMarkdown`. */
export interface ProofExplainer {
  readonly version: ProofExplainerVersion;
  readonly format: "mizzen-proof-explainer";
  readonly receipt: ProofExplainerReceipt;
  /** Every public claim, sorted by id. */
  readonly claims: readonly ProofExplainerClaim[];
  /** Every public limitation, sorted by id. */
  readonly limitations: readonly ProofExplainerLimitation[];
  readonly counts: ProofExplainerCounts;
}

/** One reason the input was refused. */
export interface ProofExplainerProblem {
  /** JSON Pointer to the offending value, such as `/assertions/1/id`; `""` is the whole input. */
  readonly path: string;
  /** Stable identifier, such as `proof-explainer.duplicate-id`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
}

/** A build either explains the receipt or names every input problem that stopped it. */
export interface ProofExplainerResult {
  readonly explainer?: ProofExplainer;
  readonly problems: readonly ProofExplainerProblem[];
}
