/**
 * The versioned public change proof card (#1628).
 *
 * A proof card is one shareable JSON document and one SVG picture built from an already-validated
 * ChangeEnvelope and a versioned verification receipt. It names what changed and whether the receipt
 * proved it: the repository and commit, the base and target snapshots, the declared scope, the
 * checks that passed, and the receipt links a reader can follow.
 *
 * The card is public by construction. It carries no evidence reference, no check command, no raw
 * output, no failure message, and no file path: base and target are snapshot ids and file counts, and
 * a scope reference or receipt link that would name a machine-local path is left out. A reader can
 * see that something was withheld only by its absence, never its value.
 *
 * `proofCardOf`, `changeProofCardJson`, and `changeProofCardSvg` live in
 * `../social/proof-card.ts`; the contract types here are type-only and add no runtime export.
 */
import type { ChangeEnvelope } from "./edit-transaction.ts";
import type { RepositoryIdentity } from "./source.ts";
import type { VerificationReceipt } from "./verification.ts";

/** The proof card format this release writes. Only 1 exists. */
export type ChangeProofCardVersion = 1;

/** What the card says about a change. `verified` requires a receipt that proves the same change. */
export type ChangeProofCardStatus = "verified" | "unverified";

/** One reason the card could not publish something, at the JSON Pointer of the field that was affected. */
export interface ChangeProofCardProblem {
  /** JSON Pointer into the card's input, such as `/receipt/subject/id`; `""` is the whole input. */
  readonly path: string;
  /** Stable identifier, such as `change-proof-card.subject`. */
  readonly code: string;
  /** What is wrong and what to supply instead, in one sentence. Never quotes a private value. */
  readonly message: string;
}

/** One side of the change as a public card shows it: the snapshot id and how many files it covers. */
export interface ChangeProofCardSnapshot {
  /** The derived snapshot id: the SHA-256 over the sorted file hashes. */
  readonly id: string;
  /** How many files the snapshot covers. A path is never printed. */
  readonly files: number;
}

/** The declared scope, with the semantic references and only the file count. */
export interface ChangeProofCardScope {
  /** Page URLs or page ids the change may touch, sorted. */
  readonly pages: readonly string[];
  /** Block ids the change may touch, sorted. */
  readonly blocks: readonly string[];
  /** Exported symbol names the change may touch, sorted. */
  readonly symbols: readonly string[];
  /** Record references the change may touch, sorted. */
  readonly records: readonly string[];
  /** How many files the scope names. A path is never printed. */
  readonly files: number;
}

/** The change the card describes. */
export interface ChangeProofCardChange {
  /** The envelope id: SHA-256 of the canonical change. */
  readonly id: string;
  /** The pinned repository, commit, and build. The envelope id binds all three. */
  readonly repository: RepositoryIdentity;
  /** The snapshot the change started from. */
  readonly base: ChangeProofCardSnapshot;
  /** The snapshot the change produces. */
  readonly target: ChangeProofCardSnapshot;
  /** The public references the change declared. */
  readonly scope: ChangeProofCardScope;
}

/** How many checks the receipt recorded. */
export interface ChangeProofCardChecks {
  /** Checks whose recorded status is `passed`. */
  readonly passed: number;
  /** Every check in the receipt. */
  readonly total: number;
}

/** What the receipt proves about this change. */
export interface ChangeProofCardVerification {
  /** `verified` exactly when `problems` is empty. */
  readonly status: ChangeProofCardStatus;
  readonly checks: ChangeProofCardChecks;
  /** Every reason the receipt does not prove this change, in a fixed order. */
  readonly problems: readonly ChangeProofCardProblem[];
}

/** One receipt a reader can follow. */
export interface ChangeProofCardReceipt {
  /** The receipt id: SHA-256 of the canonical receipt without its own id. */
  readonly id: string;
  /** A public https URL or site-relative path; absent when the input link was not public. */
  readonly link?: string;
  /** Whether this receipt was accepted for the card. */
  readonly status: ChangeProofCardStatus;
}

/** The public card as canonical JSON or as one SVG picture. */
export interface ChangeProofCard {
  readonly version: ChangeProofCardVersion;
  readonly format: "mizzen-change-proof-card";
  readonly change: ChangeProofCardChange;
  readonly verification: ChangeProofCardVerification;
  /** Every accepted or rejected receipt, sorted by id. */
  readonly receipts: readonly ChangeProofCardReceipt[];
  /** Problems that changed what the card publishes without changing its verification status. */
  readonly problems: readonly ChangeProofCardProblem[];
}

/** What a caller hands in: a parsed change, its parsed receipt, and the artifact bytes the receipt names. */
export interface ChangeProofCardInput {
  /** The validated ChangeEnvelope the card describes. */
  readonly envelope: ChangeEnvelope;
  /** The versioned verification receipt that proves the change. */
  readonly receipt: VerificationReceipt;
  /** The receipt's artifacts by path; omitted when the receipt names none. */
  readonly artifacts?: Readonly<Record<string, string | Uint8Array>>;
  /** Where a reader finds the receipt: a public https URL or a site-relative path. */
  readonly link: string;
}
