/**
 * The Independent Producer SDK (#1614, #1616): the small public surface an external generator calls to assemble,
 * validate, and write a ChangeEnvelope and a Portable Knowledge Bundle without the engine pipeline. The shapes are
 * the envelope and bundle contracts themselves, with one difference: a producer hands in explicit snapshots as
 * file-hash maps and an explicit evidence list, never an id, which the SDK derives.
 */
import type {
  ChangeEnvelope,
  ChangeEnvelopeAcceptance,
  ChangeEnvelopeEvidence,
  ChangeEnvelopeProblem,
  ChangeEnvelopeSource,
  EditTransactionScope,
} from "./edit-transaction.ts";
import type {
  KnowledgeBundleProblem,
  PortableKnowledgeBundle,
  PortableKnowledgeBundleInput,
} from "./knowledge.ts";

/** One snapshot as a producer hands it in: repository-relative path to lowercase SHA-256, with no derived id. */
export type ProducerSnapshot = Readonly<Record<string, string>>;

/** Everything a producer knows about one change, before any id is derived. */
export interface ProducerChangeInput {
  /** The pinned repository, the changed file, and its source position when the producer has one. */
  readonly source: ChangeEnvelopeSource;
  /** The file hashes the change started from; the parser derives the snapshot id. */
  readonly base: ProducerSnapshot;
  /** The file hashes the change produces; the parser derives the snapshot id. */
  readonly target: ProducerSnapshot;
  /** The semantic references the change may touch. */
  readonly scope: EditTransactionScope;
  /** The evidence the change cites, each bound to the snapshot it was produced from. */
  readonly evidence: readonly ChangeEnvelopeEvidence[];
  /** The checks that prove the change, each citing evidence this input carries. */
  readonly acceptance: readonly ChangeEnvelopeAcceptance[];
}

/** The assembled change: the validated envelope and its canonical bytes, or every problem and neither. */
export interface ProducerChangeResult {
  /** The validated envelope; present exactly when `problems` is empty. */
  readonly envelope?: ChangeEnvelope;
  /** Exactly `canonicalChangeEnvelope(envelope)`: canonical JSON and one trailing LF. */
  readonly canonical?: string;
  /** Every problem found, with the JSON Pointer and stable code of the envelope contract. */
  readonly problems: readonly ChangeEnvelopeProblem[];
}

/** The bundle input a producer hands in: the bundle contract's own input shape, with the source snapshot explicit. */
export type ProducerBundleInput = PortableKnowledgeBundleInput;

/** The assembled bundle: the manifest, its canonical text, and every byte it names, or every problem and none. */
export interface ProducerBundleResult {
  /** The validated manifest; present exactly when `problems` is empty. */
  readonly bundle?: PortableKnowledgeBundle;
  /** Exactly `knowledgeBundleText(bundle)`: canonical JSON and one trailing LF. */
  readonly manifest?: string;
  /** The bundle's files, manifest last, keyed by relative path. */
  readonly files?: ReadonlyMap<string, Uint8Array>;
  /** Every problem found, with the JSON Pointer and stable code of the bundle contract. */
  readonly problems: readonly KnowledgeBundleProblem[];
}
