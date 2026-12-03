/**
 * Builds one minimal, isolated context pack per repository (#1812).
 *
 * A pack names only the repository's own scoped files and the evidence its change explicitly cites. A cited link from
 * another repository crosses the boundary only when the manifest's clearance admits its classification; a denied link
 * is reported by id and reason alone, so its path and content never appear in the pack.
 */
import type {
  ChangeSetClassification,
  ChangeSetContexts,
  ChangeSetEvidence,
  ChangeSetManifest,
  ChangeSetRepositoryContext,
} from "../contracts/change-set.ts";
import { byCodePoint } from "./contract.ts";

/** The order of classifications, lowest first. */
const CLASSIFICATION_RANK: Readonly<Record<ChangeSetClassification, number>> = {
  public: 0,
  internal: 1,
  restricted: 2,
  secret: 3,
};

/** True when a reader with `clearance` may see content classified as `classification`. */
export function classificationAllowed(clearance: ChangeSetClassification, classification: ChangeSetClassification): boolean {
  return CLASSIFICATION_RANK[classification] <= CLASSIFICATION_RANK[clearance];
}

/** Builds every repository's isolated pack, sorted by repository id. */
export function buildChangeSetContexts(changeSet: ChangeSetManifest): ChangeSetContexts {
  const evidence = new Map(changeSet.evidence.map((link) => [link.id, link] as const));
  const contexts = [...changeSet.changes]
    .sort((a, b) => byCodePoint(a.repository, b.repository))
    .map((change) => contextOf(changeSet, change.repository, change.scope, change.evidence, evidence));
  return { version: 1, contexts };
}

/** One repository's pack, with no content from another repository except an authorized evidence link. */
function contextOf(
  changeSet: ChangeSetManifest,
  repository: string,
  scope: readonly string[],
  cited: readonly string[],
  evidence: ReadonlyMap<string, ChangeSetEvidence>,
): ChangeSetRepositoryContext {
  const context: {
    repository: string;
    snapshot: string;
    files: string[];
    evidence: { id: string; repository: string; path: string }[];
    omitted: { id: string; reason: string }[];
  } = {
    repository,
    snapshot: changeSet.repositories.find((entry) => entry.identity.id === repository)!.snapshot,
    files: [...scope].sort(byCodePoint),
    evidence: [],
    omitted: [],
  };

  for (const id of [...new Set(cited)].sort(byCodePoint)) {
    const link = evidence.get(id)!;
    if (classificationAllowed(changeSet.policy.clearance, link.classification)) {
      context.evidence.push({ id: link.id, repository: link.repository, path: link.path });
    } else {
      context.omitted.push({
        id: link.id,
        reason: `Evidence \`${id}\` is ${link.classification}; the reader's clearance is ${changeSet.policy.clearance}.`,
      });
    }
  }

  return context;
}
