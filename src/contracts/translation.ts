import type { SourcePos } from "./source.ts";

/** A review is bound to the source revision the translator actually reviewed. */
export interface TranslationReviewInput {
  readonly source_sha256: string;
  readonly status: "pending" | "reviewed";
}

export type TranslationReviewState = "source" | "verified" | "stale" | "missing" | "unknown" | "invalid";

export type TranslationReviewReason = "no-page" | "invalid-declaration" | "unsupported-page" | "source-page" |
  "no-source" | "unsupported-source" | "no-review" | "source-changed" | "pending" | "source-matches";

export interface TranslationReviewPage {
  readonly url: string;
  readonly lang: string;
  readonly pos: SourcePos;
  readonly sha256?: string;
}

export interface TranslationReviewRecord {
  readonly id: string;
  readonly version: string | null;
  readonly lang: string;
  readonly status: "source" | "translation" | "fallback" | "missing";
  readonly source?: TranslationReviewPage;
  readonly resolved?: TranslationReviewPage;
  readonly review: {
    readonly state: TranslationReviewState;
    readonly reason: TranslationReviewReason;
    readonly declared?: TranslationReviewInput;
  };
}

export interface TranslationReviewReport {
  readonly format: 1;
  readonly records: readonly TranslationReviewRecord[];
  readonly problems: readonly TranslationReviewProblem[];
}

export interface TranslationReviewProblem {
  readonly id: "translation-review.invalid" | "translation-review.unsupported";
  readonly severity: "warning";
  readonly message: string;
  readonly pos: SourcePos;
}

/** The review input and fingerprint captured from a single source document. */
export interface TranslationReviewSource {
  readonly sha256?: string;
  readonly declaration?: { readonly pos: SourcePos; readonly input?: TranslationReviewInput };
}
