/**
 * The Independent Producer SDK (#1616). An external generator hands in one pinned source, explicit before and after
 * file-hash maps, and an explicit evidence list, and gets canonical bytes back with every derived id filled. The
 * assembly delegates to the Verified Change Envelope and Portable Knowledge Bundle contracts, so the SDK adds no
 * second validation rule and no hidden producer state. Every call is synchronous except the writer, reads no clock
 * or network, and gives the same bytes for the same input in any order.
 */
import type { KnowledgeBundleBuildResult } from "../contracts/knowledge.ts";
import type {
  ProducerBundleInput,
  ProducerBundleResult,
  ProducerChangeInput,
  ProducerChangeResult,
} from "../contracts/producer.ts";
import { buildPortableKnowledgeBundle, knowledgeBundleText, writePortableKnowledgeBundle } from "../knowledge/bundle.ts";
import { canonicalChangeEnvelope, parseChangeEnvelope } from "../verified-change/envelope.ts";

/** Assembles a change from explicit snapshots and evidence, then validates and canonicalizes it. */
export function produceChangeEnvelope(input: ProducerChangeInput): ProducerChangeResult {
  const { envelope, problems } = parseChangeEnvelope({
    version: 1,
    source: input.source,
    base: { files: input.base },
    target: { files: input.target },
    scope: input.scope,
    evidence: input.evidence,
    acceptance: input.acceptance,
  });
  return envelope === undefined ? { problems } : { envelope, canonical: canonicalChangeEnvelope(envelope), problems };
}

/** Assembles a portable bundle in memory from an explicit source snapshot, graph, evidence, and files. */
export function produceKnowledgeBundle(input: ProducerBundleInput): ProducerBundleResult {
  return producerResultOf(buildPortableKnowledgeBundle(input));
}

/** Writes a produced bundle to `dir`, the manifest last, so a partial write never looks complete. */
export async function writeKnowledgeBundle(dir: string, input: ProducerBundleInput): Promise<ProducerBundleResult> {
  return producerResultOf(await writePortableKnowledgeBundle(dir, input));
}

/** Adds the canonical manifest text to a build result, or keeps the problems and nothing else. */
function producerResultOf(result: KnowledgeBundleBuildResult): ProducerBundleResult {
  if (result.bundle === undefined || result.files === undefined) return { problems: result.problems };
  return { bundle: result.bundle, manifest: knowledgeBundleText(result.bundle), files: result.files, problems: result.problems };
}

/** The validators and canonical writers a producer needs to check what it assembled and what a consumer reads. */
export { canonicalChangeEnvelope, parseChangeEnvelope } from "../verified-change/envelope.ts";
export { knowledgeBundleText, readPortableKnowledgeBundle, verifyPortableKnowledgeBundle } from "../knowledge/bundle.ts";
