/**
 * Stages one atomic proposal per repository (#1816).
 *
 * Each repository's patches are checked together: a duplicate file or malformed patch fails that repository's proposal
 * whole, and the proposal then lists no applied files. Other repositories are staged independently, so one failure never
 * hides or partially applies another repository's patch. Every proposal carries every repository's status, and the
 * original manifest is untouched: staging is pure data.
 */
import type {
  ChangeSetManifest,
  ChangeSetProposal,
  ChangeSetProposalFile,
  ChangeSetProposalResult,
} from "../contracts/change-set.ts";
import type { TaskProblem } from "../contracts/task.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { hashSource } from "../edits/patch.ts";
import { byCodePoint } from "../coordination/graph.ts";

/** Stages every repository's proposal without reading or writing a file. */
export function stageChangeSetProposals(changeSet: ChangeSetManifest): ChangeSetProposalResult {
  const problems: TaskProblem[] = [];
  const staged: { repository: string; proposal: Omit<ChangeSetProposal, "related"> }[] = [];

  changeSet.changes.forEach((change, changeIndex) => {
    const repoProblems: TaskProblem[] = [];
    const files: ChangeSetProposalFile[] = [];
    const seen = new Set<string>();

    change.patches.forEach((patch, patchIndex) => {
      const path = `/changes/${changeIndex}/patches/${patchIndex}/file`;
      if (seen.has(patch.file)) {
        repoProblems.push({
          path,
          code: "cross-repo.patch-conflict",
          message: `Repository \`${change.repository}\` lists \`${patch.file}\` more than once; a proposal is atomic per repository.`,
        });
        return;
      }
      seen.add(patch.file);
      files.push({ file: patch.file, beforeHash: hashSource(patch.before), afterHash: hashSource(patch.after) });
    });

    problems.push(...repoProblems);
    const repository = changeSet.repositories.find((entry) => entry.identity.id === change.repository)!;
    staged.push({
      repository: change.repository,
      proposal: {
        version: 1,
        id: sha256(canonicalJson({ repository: repository.identity, snapshot: repository.snapshot, title: change.title, patches: change.patches })),
        repository: repository.identity,
        snapshot: repository.snapshot,
        title: change.title,
        status: repoProblems.length === 0 ? "ready" : "failed",
        files: repoProblems.length === 0 ? files.sort((a, b) => byCodePoint(a.file, b.file)) : [],
        diff: change.diff,
        problems: repoProblems,
      },
    });
  });

  const statuses = staged
    .map(({ repository, proposal }) => ({ repository, status: proposal.status }))
    .sort((a, b) => byCodePoint(a.repository, b.repository));
  return {
    version: 1,
    proposals: staged
      .map(({ proposal }) => ({ ...proposal, related: statuses }))
      .sort((a, b) => byCodePoint(a.repository.id, b.repository.id)),
    problems,
  };
}
