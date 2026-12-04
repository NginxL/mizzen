/**
 * The versioned Verification Timeline (#1664, #1669, #1671): one HTML page and one JSONL document that project a parsed
 * trace into the ordered task, change, check, approval, and publish-proposal events a reader replays, with an explicit
 * gap wherever a receipt is missing or an approval is not valid.
 *
 * The timeline adds no second trace format. It reads a `TraceDocument`, so every entry is a recorded event and every
 * reference is the safe value that contract already holds. An entry is never invented: an event that is not one of the
 * named phases is still published as `event`, and an unresolved event keeps its status instead of disappearing.
 *
 * Trace receipts are the only receipt source. A `VerificationReceipt` carries hashed check, proof, and artifact bodies
 * that a trace receipt does not, so mapping one into the other would invent fields; the timeline therefore reports a
 * trace result with no trace receipt as a gap instead of fabricating a richer receipt.
 *
 * `buildVerificationTimeline`, `verificationTimelineJsonl`, and `verificationTimelineHtml` live in
 * `../trace/verification-timeline.ts`; the contract types here are type-only and add no runtime export.
 */
import type { VisibilityValue } from "./permissions.ts";
import type { TraceDocument, TraceEventStatus, TraceLinks, TraceTask } from "./trace.ts";

/** The Verification Timeline format this release writes. Only 1 exists. */
export type VerificationTimelineVersion = 1;

/** What one recorded event contributes to the timeline. */
export type VerificationTimelineEntryKind = "change" | "check" | "approval" | "publish" | "event";

/** The stable gap codes a timeline publishes. */
export type VerificationTimelineGapCode =
  | "verification-timeline.missing-receipt"
  | "verification-timeline.invalid-approval";

/** The rule for one reference the trace names, read with the same visibility vocabulary as a page. */
export interface VerificationTimelineAccess {
  /** The safe reference the trace names, such as `checks/link.txt`. */
  readonly reference: string;
  /** `public`, `private`, or the audiences that may read the reference. */
  readonly visibility: VisibilityValue;
}

/** One explicit gap: a result with no receipt, or an approval that is not valid. */
export interface VerificationTimelineGap {
  /** The event sequence the gap belongs to. */
  readonly sequence: number;
  /** The entry kind the gap belongs to. */
  readonly kind: VerificationTimelineEntryKind;
  /** Stable identifier such as `verification-timeline.missing-receipt`. */
  readonly code: VerificationTimelineGapCode;
  /** What is wrong and what to record instead, in one sentence. Never quotes a withheld value. */
  readonly message: string;
}

/** One recorded event, in trace order. */
export interface VerificationTimelineEntry {
  /** The event's position in the trace. */
  readonly sequence: number;
  /** The phase the event contributes to; `event` keeps a recorded event that is not one of the named phases. */
  readonly kind: VerificationTimelineEntryKind;
  /** The command or capability that ran, such as `edit.apply` or `publish.propose`. */
  readonly capability: string;
  /** How the event ended; `skipped` is never read as a pass. */
  readonly status: TraceEventStatus;
  /** The source file, absent when the event names none or the reader may not see it. */
  readonly file?: string;
  /** The safe result reference, absent when the event produced none or the reader may not see it. */
  readonly result?: string;
  /** The trace receipt id that backs {@link result}, absent when it is missing or withheld. */
  readonly receipt?: string;
  /** The safe links the event recorded, with the references this reader may not see removed. */
  readonly links?: TraceLinks;
  /** Why the event happened, already redacted by the trace parser. */
  readonly reason?: string;
  /** The policy that required or allowed an approval, decision, or refusal. */
  readonly policy?: string;
  /** Present exactly when this entry has a gap. */
  readonly gap?: VerificationTimelineGap;
}

/** The public timeline: the task, every recorded event in order, and the explicit gaps. */
export interface VerificationTimeline {
  readonly version: VerificationTimelineVersion;
  readonly format: "mizzen-verification-timeline";
  /** The trace's task id and one-sentence goal. */
  readonly task: TraceTask;
  /** The input snapshot the run was pinned to. */
  readonly snapshot: string;
  /** The trace id the timeline was built from, before restricted references were withheld. */
  readonly sourceTrace: string;
  /** The audiences the timeline was filtered for, sorted; empty for the public reader. */
  readonly audience: readonly string[];
  /** Every recorded event, in trace order; a missing receipt or invalid approval never removes the entry. */
  readonly entries: readonly VerificationTimelineEntry[];
  /** Every gap, in entry order. */
  readonly gaps: readonly VerificationTimelineGap[];
  /** True exactly when no gap exists; a failed check is visible in its status, not a gap. */
  readonly complete: boolean;
  /** How many references were withheld from this reader. */
  readonly withheld: number;
}

/** What a caller hands in. */
export interface VerificationTimelineInput {
  /** `VERIFICATION_TIMELINE_VERSION`; this release reads only 1. */
  readonly version: 1;
  /** The parsed trace to project; it is parsed again so an unchecked value cannot widen the timeline. */
  readonly trace: TraceDocument;
  /** Visibility per reference; a reference absent here is public. */
  readonly access?: readonly VerificationTimelineAccess[];
  /** Audiences the reader holds; empty or absent means the public reader. */
  readonly audience?: readonly string[];
}

/** One reason the timeline refused an input. */
export interface VerificationTimelineProblem {
  /** JSON Pointer to the offending value, such as `/access/0`; `""` is the whole value. */
  readonly path: string;
  /** Stable identifier, such as `verification-timeline.duplicate-access`. */
  readonly code: string;
  /** What is wrong and what to supply instead, in one sentence. Never quotes a withheld value. */
  readonly message: string;
}

/** The result of building: the timeline only when the input passed, otherwise every problem found. */
export interface VerificationTimelineResult {
  readonly timeline?: VerificationTimeline;
  readonly problems: readonly VerificationTimelineProblem[];
}
