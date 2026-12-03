/**
 * The coordinated change set: parse, order, verify, plan, resume, and invalidate (#1774-#1835).
 *
 * A manifest names every repository by a stable id, commit, and build hash, one change per repository, its dependency
 * edges, the reader's clearance, and the acceptance criteria that prove the whole set. Parsing refuses an ambiguous
 * repository (a duplicate id), a change for an unknown repository, and a missing snapshot before any work starts.
 * Ordering is Kahn's algorithm with a code-point tie-break; a cycle is reported at the dependency edge that closes it,
 * and repositories outside the cycle keep their place in the order.
 *
 * Proposals are staged elsewhere and never write. Verification requires each proposal to be ready, to match its
 * repository's pinned identity and snapshot, and to have every dependency verified; any failed check or missing
 * proposal makes the whole set unready. Pull-request plans are proposals for an approved host, never side effects.
 * A persisted state resumes from healthy applied work without reapplying it, and a moved base snapshot invalidates the
 * old proposal and every proposal that depends on it until the set is replanned and checked again.
 */
import type {
  ChangeSetChange,
  ChangeSetCheck,
  ChangeSetEvidence,
  ChangeSetInvalidation,
  ChangeSetManifest,
  ChangeSetOrderResult,
  ChangeSetParseResult,
  ChangeSetProposal,
  ChangeSetPullRequestPlans,
  ChangeSetRepository,
  ChangeSetRepositoryState,
  ChangeSetResume,
  ChangeSetRunState,
  ChangeSetStaleProposal,
  ChangeSetVerification,
  ChangeSetVerificationEntry,
  ChangeSetVerificationState,
} from "../contracts/change-set.ts";
import type { RepositoryIdentity } from "../contracts/source.ts";
import { sameRepositoryIdentity } from "../contracts/source.ts";
import type { TaskAcceptanceCriterion, TaskProblem } from "../contracts/task.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { classificationAllowed } from "../federation/repository-context.ts";
import { byCodePoint } from "./graph.ts";

/** The classifications a manifest may name. */
const CLASSIFICATIONS = ["public", "internal", "restricted", "secret"] as const;

/** The check outcomes a manifest may name. */
const CHECK_STATUSES = ["passed", "failed", "skipped"] as const;

/** A repository id: lowercase words joined by dashes, so it never contains a `/`. */
const NAME = /^[a-z][a-z0-9-]*$/;

/** A commit or build hash: hexadecimal, at least seven characters. */
const HASH = /^[0-9a-f]{7,64}$/;

/** True for a plain JSON object. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True for a non-empty string after trimming. */
function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** A relative path that stays inside the repository: no absolute path, drive letter, or `..` segment. */
function isRelativePath(value: string): boolean {
  const normalized = value.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) return false;
  return !normalized.split("/").some((segment) => segment === "..");
}

/** Reads one repository identity, or reports every missing field. */
function parseIdentity(value: unknown, path: string, problems: TaskProblem[]): RepositoryIdentity | undefined {
  if (!isObject(value)) {
    problems.push({ path, code: "cross-repo.invalid-identity", message: "A repository identity must be an object with `id`, `commit`, and `build`." });
    return undefined;
  }
  const before = problems.length;
  if (!isText(value.id) || !NAME.test(value.id)) {
    problems.push({ path: `${path}/id`, code: "cross-repo.invalid-identity", message: "A repository id must be lowercase words joined by dashes." });
  }
  if (!isText(value.commit) || !HASH.test(value.commit)) {
    problems.push({ path: `${path}/commit`, code: "cross-repo.missing-commit", message: "A repository identity needs the pinned commit id, at least seven hexadecimal characters." });
  }
  if (!isText(value.build) || !HASH.test(value.build)) {
    problems.push({ path: `${path}/build`, code: "cross-repo.missing-build", message: "A repository identity needs the build hash, at least seven hexadecimal characters." });
  }
  if (problems.length !== before) return undefined;
  return { id: value.id as string, commit: value.commit as string, build: value.build as string };
}

/** Reads one repository, or reports every missing field. */
function parseRepository(value: unknown, path: string, problems: TaskProblem[]): ChangeSetRepository | undefined {
  if (!isObject(value)) {
    problems.push({ path, code: "cross-repo.invalid-repository", message: "A repository must be an object." });
    return undefined;
  }
  const before = problems.length;
  const identity = parseIdentity(value.identity, `${path}/identity`, problems);
  if (!isText(value.name)) {
    problems.push({ path: `${path}/name`, code: "cross-repo.invalid-repository", message: "A repository needs a display name." });
  }
  if (!isText(value.path) || !isRelativePath(value.path)) {
    problems.push({ path: `${path}/path`, code: "cross-repo.invalid-repository", message: "A repository path must be relative and stay inside its folder." });
  }
  if (!isText(value.snapshot)) {
    problems.push({ path: `${path}/snapshot`, code: "cross-repo.missing-snapshot", message: "A repository needs the snapshot id it was read at." });
  }
  if (!CLASSIFICATIONS.includes(value.classification as (typeof CLASSIFICATIONS)[number])) {
    problems.push({ path: `${path}/classification`, code: "cross-repo.invalid-classification", message: `A classification must be one of ${CLASSIFICATIONS.join(", ")}.` });
  }
  if (problems.length !== before || identity === undefined) return undefined;
  return {
    identity,
    name: value.name as string,
    path: (value.path as string).replace(/\\/g, "/"),
    snapshot: value.snapshot as string,
    classification: value.classification as ChangeSetRepository["classification"],
  };
}

/** Reads one file patch, or reports what is missing. */
function parsePatch(value: unknown, path: string, problems: TaskProblem[]): { file: string; before: string; after: string } | undefined {
  if (!isObject(value)) {
    problems.push({ path, code: "cross-repo.invalid-patch", message: "A patch must be an object with `file`, `before`, and `after`." });
    return undefined;
  }
  const before = problems.length;
  if (!isText(value.file) || !isRelativePath(value.file)) {
    problems.push({ path: `${path}/file`, code: "cross-repo.invalid-patch", message: "A patch file must be relative and stay inside its repository." });
  }
  if (typeof value.before !== "string") {
    problems.push({ path: `${path}/before`, code: "cross-repo.invalid-patch", message: "A patch needs the exact text before it applies." });
  }
  if (typeof value.after !== "string") {
    problems.push({ path: `${path}/after`, code: "cross-repo.invalid-patch", message: "A patch needs the text that takes its place." });
  }
  if (problems.length !== before) return undefined;
  return { file: (value.file as string).replace(/\\/g, "/"), before: value.before as string, after: value.after as string };
}

/** Reads one change, or reports every missing field. */
function parseChange(value: unknown, path: string, problems: TaskProblem[]): ChangeSetChange | undefined {
  if (!isObject(value)) {
    problems.push({ path, code: "cross-repo.invalid-change", message: "A change must be an object." });
    return undefined;
  }
  const before = problems.length;
  if (!isText(value.repository) || !NAME.test(value.repository)) {
    problems.push({ path: `${path}/repository`, code: "cross-repo.invalid-change", message: "A change must name a repository id." });
  }
  if (!isText(value.title)) {
    problems.push({ path: `${path}/title`, code: "cross-repo.invalid-change", message: "A change needs a proposed title." });
  }
  if (typeof value.diff !== "string") {
    problems.push({ path: `${path}/diff`, code: "cross-repo.invalid-change", message: "A change needs its unified diff as text." });
  }

  const scope: string[] = [];
  if (!Array.isArray(value.scope) || !value.scope.every((entry) => typeof entry === "string" && isRelativePath(entry))) {
    problems.push({ path: `${path}/scope`, code: "cross-repo.invalid-change", message: "A scope must list repository-relative paths." });
  } else {
    scope.push(...(value.scope as string[]).map((entry) => entry.replace(/\\/g, "/")));
  }

  const dependsOn: string[] = [];
  if (!Array.isArray(value.dependsOn) || !value.dependsOn.every((entry) => typeof entry === "string" && NAME.test(entry))) {
    problems.push({ path: `${path}/dependsOn`, code: "cross-repo.invalid-change", message: "Dependencies must name repository ids." });
  } else {
    for (const dependency of value.dependsOn as string[]) {
      if (dependsOn.includes(dependency)) {
        problems.push({ path: `${path}/dependsOn`, code: "cross-repo.duplicate-dependency", message: `The dependency \`${dependency}\` is listed more than once.` });
      } else {
        dependsOn.push(dependency);
      }
    }
  }

  const patches: { file: string; before: string; after: string }[] = [];
  if (!Array.isArray(value.patches) || value.patches.length === 0) {
    problems.push({ path: `${path}/patches`, code: "cross-repo.invalid-change", message: "A change needs at least one file patch." });
  } else {
    value.patches.forEach((entry, index) => {
      const patch = parsePatch(entry, `${path}/patches/${index}`, problems);
      if (patch !== undefined) patches.push(patch);
    });
  }

  const checks: ChangeSetCheck[] = [];
  if (!Array.isArray(value.checks)) {
    problems.push({ path: `${path}/checks`, code: "cross-repo.invalid-change", message: "Checks must be a list." });
  } else {
    const seen = new Set<string>();
    value.checks.forEach((entry, index) => {
      if (!isObject(entry) || !isText(entry.id) || !CHECK_STATUSES.includes(entry.status as (typeof CHECK_STATUSES)[number])) {
        problems.push({ path: `${path}/checks/${index}`, code: "cross-repo.invalid-check", message: "A check needs an id and a passed, failed, or skipped status." });
        return;
      }
      if (seen.has(entry.id as string)) {
        problems.push({ path: `${path}/checks/${index}/id`, code: "cross-repo.duplicate-check", message: `The check \`${entry.id}\` is listed more than once.` });
        return;
      }
      seen.add(entry.id as string);
      checks.push({ id: entry.id as string, status: entry.status as ChangeSetCheck["status"] });
    });
  }

  const evidence: string[] = [];
  if (!Array.isArray(value.evidence) || !value.evidence.every((entry) => typeof entry === "string" && entry !== "")) {
    problems.push({ path: `${path}/evidence`, code: "cross-repo.invalid-change", message: "Evidence must name its ids." });
  } else {
    for (const id of value.evidence as string[]) {
      if (!evidence.includes(id)) evidence.push(id);
    }
  }

  if (problems.length !== before) return undefined;
  return {
    repository: value.repository as string,
    title: value.title as string,
    scope,
    dependsOn,
    patches,
    checks,
    evidence,
    diff: value.diff as string,
  };
}

/** Reads one evidence link, or reports every missing field. */
function parseEvidence(value: unknown, path: string, problems: TaskProblem[]): ChangeSetEvidence | undefined {
  if (!isObject(value)) {
    problems.push({ path, code: "cross-repo.invalid-evidence", message: "Evidence must be an object." });
    return undefined;
  }
  const before = problems.length;
  if (!isText(value.id)) {
    problems.push({ path: `${path}/id`, code: "cross-repo.invalid-evidence", message: "Evidence needs an id." });
  }
  if (!isText(value.repository) || !NAME.test(value.repository)) {
    problems.push({ path: `${path}/repository`, code: "cross-repo.invalid-evidence", message: "Evidence must name the repository that owns it." });
  }
  if (!isText(value.path) || !isRelativePath(value.path)) {
    problems.push({ path: `${path}/path`, code: "cross-repo.invalid-evidence", message: "Evidence needs a repository-relative path." });
  }
  if (!CLASSIFICATIONS.includes(value.classification as (typeof CLASSIFICATIONS)[number])) {
    problems.push({ path: `${path}/classification`, code: "cross-repo.invalid-classification", message: `Evidence classification must be one of ${CLASSIFICATIONS.join(", ")}.` });
  }
  if (problems.length !== before) return undefined;
  return {
    id: value.id as string,
    repository: value.repository as string,
    path: (value.path as string).replace(/\\/g, "/"),
    classification: value.classification as ChangeSetEvidence["classification"],
  };
}

/** Reads the acceptance criteria, or reports every missing field. */
function parseAcceptance(value: unknown, problems: TaskProblem[]): TaskAcceptanceCriterion[] {
  if (!Array.isArray(value) || value.length === 0) {
    problems.push({ path: "/acceptance", code: "cross-repo.missing-acceptance", message: "The change set needs at least one acceptance criterion." });
    return [];
  }
  const acceptance: TaskAcceptanceCriterion[] = [];
  const seen = new Set<string>();
  value.forEach((entry, index) => {
    const path = `/acceptance/${index}`;
    if (!isObject(entry) || !isText(entry.id) || !isText(entry.statement)) {
      problems.push({ path, code: "cross-repo.invalid-acceptance", message: "A criterion needs an id and a statement." });
      return;
    }
    if (seen.has(entry.id as string)) {
      problems.push({ path: `${path}/id`, code: "cross-repo.duplicate-acceptance", message: `The criterion \`${entry.id}\` is listed more than once.` });
      return;
    }
    if (entry.check !== undefined && !isText(entry.check)) {
      problems.push({ path: `${path}/check`, code: "cross-repo.invalid-acceptance", message: "A check id must be a non-empty string." });
      return;
    }
    if (entry.review !== undefined && entry.review !== true) {
      problems.push({ path: `${path}/review`, code: "cross-repo.invalid-acceptance", message: "`review` must be true when present." });
      return;
    }
    seen.add(entry.id as string);
    acceptance.push({
      id: entry.id as string,
      statement: entry.statement as string,
      ...(entry.check === undefined ? {} : { check: entry.check as string }),
      ...(entry.review === undefined ? {} : { review: true as const }),
    });
  });
  return acceptance;
}

/**
 * Parses and validates a change-set manifest. The result names every problem at its JSON Pointer; a manifest with any
 * problem returns no change set, so a caller never starts work on a partial set.
 */
export function parseChangeSet(value: unknown): ChangeSetParseResult {
  const problems: TaskProblem[] = [];
  if (!isObject(value)) {
    return { problems: [{ path: "", code: "cross-repo.invalid-manifest", message: "The change set must be a JSON object." }] };
  }
  if (value.version !== 1) {
    problems.push({ path: "/version", code: "cross-repo.version", message: "The change-set version must be 1." });
  }
  if (!isText(value.goal)) {
    problems.push({ path: "/goal", code: "cross-repo.invalid-manifest", message: "The change set needs a goal." });
  }

  const repositories: ChangeSetRepository[] = [];
  if (!Array.isArray(value.repositories) || value.repositories.length === 0) {
    problems.push({ path: "/repositories", code: "cross-repo.invalid-manifest", message: "The change set must name at least one repository." });
  } else {
    value.repositories.forEach((entry, index) => {
      const repository = parseRepository(entry, `/repositories/${index}`, problems);
      if (repository !== undefined) repositories.push(repository);
    });
  }

  const changes: ChangeSetChange[] = [];
  if (!Array.isArray(value.changes) || value.changes.length === 0) {
    problems.push({ path: "/changes", code: "cross-repo.invalid-manifest", message: "The change set must name at least one change." });
  } else {
    value.changes.forEach((entry, index) => {
      const change = parseChange(entry, `/changes/${index}`, problems);
      if (change !== undefined) changes.push(change);
    });
  }

  const evidence: ChangeSetEvidence[] = [];
  if (!Array.isArray(value.evidence)) {
    problems.push({ path: "/evidence", code: "cross-repo.invalid-manifest", message: "Evidence must be a list, empty when nothing is cited." });
  } else {
    value.evidence.forEach((entry, index) => {
      const link = parseEvidence(entry, `/evidence/${index}`, problems);
      if (link !== undefined) evidence.push(link);
    });
  }

  let policy: ChangeSetManifest["policy"] | undefined;
  if (!isObject(value.policy)) {
    problems.push({ path: "/policy", code: "cross-repo.invalid-manifest", message: "The change set needs a policy." });
  } else {
    const before = problems.length;
    if (!CLASSIFICATIONS.includes(value.policy.clearance as (typeof CLASSIFICATIONS)[number])) {
      problems.push({ path: "/policy/clearance", code: "cross-repo.invalid-classification", message: `Clearance must be one of ${CLASSIFICATIONS.join(", ")}.` });
    }
    if (value.policy.approval !== "host") {
      problems.push({ path: "/policy/approval", code: "cross-repo.invalid-policy", message: "Approval must be `host`; creation and merge belong to an approved host action." });
    }
    if (problems.length === before) {
      policy = {
        clearance: value.policy.clearance as ChangeSetManifest["policy"]["clearance"],
        approval: "host",
      };
    }
  }

  const acceptance = parseAcceptance(value.acceptance, problems);

  const repositoryIds = new Map<string, string>();
  repositories.forEach((repository, index) => {
    const seen = repositoryIds.get(repository.identity.id);
    if (seen !== undefined) {
      problems.push({
        path: `/repositories/${index}/identity/id`,
        code: "cross-repo.duplicate-repository",
        message: `The repository id \`${repository.identity.id}\` is already used at ${seen}; a change would be ambiguous.`,
      });
    } else {
      repositoryIds.set(repository.identity.id, `/repositories/${index}`);
    }
  });

  const changeRepositories = new Map<string, string>();
  changes.forEach((change, index) => {
    const seen = changeRepositories.get(change.repository);
    if (seen !== undefined) {
      problems.push({
        path: `/changes/${index}/repository`,
        code: "cross-repo.duplicate-change",
        message: `Repository \`${change.repository}\` already has a change at ${seen}; a repository has one atomic proposal.`,
      });
      return;
    }
    changeRepositories.set(change.repository, `/changes/${index}`);
    if (!repositoryIds.has(change.repository)) {
      problems.push({
        path: `/changes/${index}/repository`,
        code: "cross-repo.unknown-repository",
        message: `The change names \`${change.repository}\`, which is not in the repository list.`,
      });
    }
  });

  repositories.forEach((repository) => {
    if (!changeRepositories.has(repository.identity.id)) {
      problems.push({
        path: "/changes",
        code: "cross-repo.missing-change",
        message: `Repository \`${repository.identity.id}\` has no change; every repository in the set needs its own proposal.`,
      });
    }
  });

  changes.forEach((change, index) => {
    change.dependsOn.forEach((dependency, dependencyIndex) => {
      if (!repositoryIds.has(dependency)) {
        problems.push({
          path: `/changes/${index}/dependsOn/${dependencyIndex}`,
          code: "cross-repo.unknown-dependency",
          message: `Repository \`${change.repository}\` depends on \`${dependency}\`, which is not in the repository list.`,
        });
      }
    });
  });

  const evidenceIds = new Map<string, string>();
  evidence.forEach((link, index) => {
    const seen = evidenceIds.get(link.id);
    if (seen !== undefined) {
      problems.push({ path: `/evidence/${index}/id`, code: "cross-repo.duplicate-evidence", message: `The evidence id \`${link.id}\` is already used at ${seen}.` });
    } else {
      evidenceIds.set(link.id, `/evidence/${index}`);
    }
    if (!repositoryIds.has(link.repository)) {
      problems.push({ path: `/evidence/${index}/repository`, code: "cross-repo.unknown-repository", message: `Evidence \`${link.id}\` belongs to \`${link.repository}\`, which is not in the repository list.` });
    }
  });

  changes.forEach((change, index) => {
    change.evidence.forEach((id, evidenceIndex) => {
      if (!evidenceIds.has(id)) {
        problems.push({
          path: `/changes/${index}/evidence/${evidenceIndex}`,
          code: "cross-repo.unknown-evidence",
          message: `The change cites evidence \`${id}\`, which the manifest does not declare.`,
        });
      }
    });
  });

  const checks = new Set(changes.flatMap((change) => change.checks.map((check) => check.id)));
  acceptance.forEach((criterion, index) => {
    if (criterion.check !== undefined && !checks.has(criterion.check)) {
      problems.push({
        path: `/acceptance/${index}/check`,
        code: "cross-repo.unknown-check",
        message: `The criterion \`${criterion.id}\` names check \`${criterion.check}\`, which no change declares.`,
      });
    }
  });

  if (problems.length > 0 || policy === undefined) return { problems };
  return {
    changeSet: {
      version: 1,
      goal: value.goal as string,
      repositories,
      changes,
      evidence,
      policy,
      acceptance,
    },
    problems: [],
  };
}

/** The change for one repository, or `undefined` in an invalid manifest. */
function changeOf(changeSet: ChangeSetManifest, repository: string): ChangeSetChange | undefined {
  return changeSet.changes.find((change) => change.repository === repository);
}

/**
 * Orders repositories by their dependency graph. The smaller id goes first among equal prerequisites. A repository that
 * never becomes ready is part of a cycle or depends on one; it is reported at the edge that closes a cycle, and every
 * independent repository keeps its place in `order`.
 */
export function orderChangeSet(changeSet: ChangeSetManifest): ChangeSetOrderResult {
  const ids = changeSet.repositories.map((repository) => repository.identity.id).sort(byCodePoint);
  const dependencies = new Map<string, readonly string[]>();
  for (const id of ids) dependencies.set(id, [...(changeOf(changeSet, id)?.dependsOn ?? [])].sort(byCodePoint));

  const resolved = new Set<string>();
  const order: string[] = [];
  let progress = true;
  while (progress) {
    progress = false;
    for (const id of ids) {
      if (resolved.has(id)) continue;
      const dependsOn = dependencies.get(id)!;
      if (!dependsOn.every((dependency) => resolved.has(dependency))) continue;
      resolved.add(id);
      order.push(id);
      progress = true;
    }
  }

  const blocked = ids.filter((id) => !resolved.has(id));
  const blockedSet = new Set(blocked);
  const problems: TaskProblem[] = [];
  if (blocked.length > 0) {
    const cycle = findCycle(blocked, dependencies, blockedSet);
    if (cycle !== undefined) {
      const last = cycle[cycle.length - 1]!;
      const first = cycle[0]!;
      const changeIndex = changeSet.changes.findIndex((change) => change.repository === last);
      const dependencyIndex = changeSet.changes[changeIndex]?.dependsOn.indexOf(first) ?? -1;
      problems.push({
        path: changeIndex >= 0 && dependencyIndex >= 0 ? `/changes/${changeIndex}/dependsOn/${dependencyIndex}` : "/changes",
        code: "cross-repo.dependency-cycle",
        message: `Repositories ${cycle.map((id) => `\`${id}\``).join(" → ")} → \`${first}\` form a dependency cycle; fix it before any edit.`,
      });
    }
  }

  return { version: 1, order, blocked, problems };
}

/** The first cycle among the blocked repositories, starting from the smallest id. */
function findCycle(
  blocked: readonly string[],
  dependencies: ReadonlyMap<string, readonly string[]>,
  blockedSet: ReadonlySet<string>,
): string[] | undefined {
  for (const start of blocked) {
    const path: string[] = [];
    const positions = new Map<string, number>();
    let current: string | undefined = start;
    while (current !== undefined && blockedSet.has(current)) {
      const position = positions.get(current);
      if (position !== undefined) return path.slice(position);
      positions.set(current, path.length);
      path.push(current);
      current = dependencies.get(current)?.find((dependency) => blockedSet.has(dependency));
    }
  }
  return undefined;
}

/** True when a proposal names the manifest's pinned repository and snapshot. */
function proposalIsCurrent(proposal: ChangeSetProposal, repository: ChangeSetRepository): boolean {
  return sameRepositoryIdentity(proposal.repository, repository.identity) && proposal.snapshot === repository.snapshot;
}

/** The manifest's own identity: a hash over everything a resumed state must match. */
export function changeSetIdOf(changeSet: ChangeSetManifest): string {
  return sha256(canonicalJson(changeSet));
}

/**
 * Verifies the whole set. A repository needs a ready proposal that matches its pinned identity and snapshot, every
 * dependency verified, and every declared check passed. A missing or failed proposal blocks its dependents, and any
 * failed check, cycle, or unproved acceptance criterion makes the whole set unready.
 */
export function verifyChangeSet(input: {
  readonly changeSet: ChangeSetManifest;
  readonly proposals: readonly ChangeSetProposal[];
}): ChangeSetVerification {
  const { changeSet, proposals } = input;
  const order = orderChangeSet(changeSet);
  const byRepository = new Map(proposals.map((proposal) => [proposal.repository.id, proposal] as const));
  const entries = new Map<string, ChangeSetVerificationEntry>();

  for (const id of [...order.order, ...order.blocked]) {
    const repository = changeSet.repositories.find((entry) => entry.identity.id === id)!;
    const change = changeOf(changeSet, id)!;
    const dependencies = [...change.dependsOn].sort(byCodePoint);
    const missing = dependencies.filter((dependency) => entries.get(dependency)?.state !== "verified");
    const proposal = byRepository.get(id);

    if (missing.length > 0) {
      entries.set(id, entry(id, "blocked", missing, change, `Waits for ${missing.map((dependency) => `\`${dependency}\``).join(", ")} to verify.`));
      continue;
    }
    if (proposal === undefined) {
      entries.set(id, entry(id, "blocked", [id], change, `No proposal was staged for \`${id}\`; its patch is required.`));
      continue;
    }
    if (proposal.status !== "ready") {
      const state: ChangeSetVerificationState = proposal.status === "failed" ? "failed" : "blocked";
      entries.set(id, entry(id, state, [], change, `The proposal for \`${id}\` is ${proposal.status}; the set cannot pass.`));
      continue;
    }
    if (!proposalIsCurrent(proposal, repository)) {
      entries.set(id, entry(id, "blocked", [], change, `The proposal for \`${id}\` was planned against another commit, build, or snapshot; replan it.`));
      continue;
    }
    const failed = change.checks.filter((check) => check.status === "failed").map((check) => check.id);
    if (failed.length > 0) {
      entries.set(id, entry(id, "failed", [], change, `Check${failed.length === 1 ? "" : "s"} ${failed.map((check) => `\`${check}\``).join(", ")} failed.`));
      continue;
    }
    const skipped = change.checks.filter((check) => check.status === "skipped").map((check) => check.id);
    if (skipped.length > 0) {
      entries.set(id, entry(id, "blocked", [], change, `Check${skipped.length === 1 ? "" : "s"} ${skipped.map((check) => `\`${check}\``).join(", ")} did not run; skipping is not proof.`));
      continue;
    }
    entries.set(id, entry(id, "verified", [], change, `The proposal and every check for \`${id}\` passed.`));
  }

  const problems = [...order.problems];
  const passed = new Set(changeSet.changes.flatMap((change) => change.checks.filter((check) => check.status === "passed").map((check) => check.id)));
  changeSet.acceptance.forEach((criterion, index) => {
    if (criterion.check !== undefined && !passed.has(criterion.check)) {
      problems.push({
        path: `/acceptance/${index}/check`,
        code: "cross-repo.acceptance-unproved",
        message: `The criterion \`${criterion.id}\` needs check \`${criterion.check}\`, which no repository reports as passed.`,
      });
    }
  });

  const orderedEntries = [...order.order, ...order.blocked].map((id) => entries.get(id)!);
  return {
    version: 1,
    ready: problems.length === 0 && orderedEntries.every((row) => row.state === "verified"),
    entries: orderedEntries,
    problems,
  };
}

/** One verification row. */
function entry(
  repository: string,
  state: ChangeSetVerificationState,
  missing: readonly string[],
  change: ChangeSetChange,
  reason: string,
): ChangeSetVerificationEntry {
  return { repository, state, missing, checks: change.checks, reason };
}

/** Plans one pull request per repository, ready only for a verified repository. Nothing is created or merged. */
export function planChangeSetPullRequests(input: {
  readonly changeSet: ChangeSetManifest;
  readonly verification: ChangeSetVerification;
}): ChangeSetPullRequestPlans {
  const { changeSet, verification } = input;
  const verified = new Map(verification.entries.map((row) => [row.repository, row.state] as const));
  const evidence = new Map(changeSet.evidence.map((link) => [link.id, link] as const));

  const plans: ChangeSetPullRequestPlans["plans"] = [...changeSet.changes]
    .sort((a, b) => byCodePoint(a.repository, b.repository))
    .map((change) => {
      const repository = changeSet.repositories.find((entry) => entry.identity.id === change.repository)!;
      const allowed = [];
      const withheld = [];
      for (const id of [...new Set(change.evidence)].sort(byCodePoint)) {
        const link = evidence.get(id)!;
        if (classificationAllowed(changeSet.policy.clearance, link.classification)) {
          allowed.push({ id: link.id, repository: link.repository, path: link.path });
        } else {
          withheld.push(id);
        }
      }
      return {
        repository: change.repository,
        title: change.title,
        scope: [...change.scope].sort(byCodePoint),
        evidence: allowed,
        withheld,
        dependsOn: [...change.dependsOn].sort(byCodePoint),
        base: repository.identity,
        snapshot: repository.snapshot,
        status: verified.get(change.repository) === "verified" ? ("ready" as const) : ("blocked" as const),
        create: { action: "pull-request" as const, requires: "approval" as const, executed: false as const },
        merge: { action: "merge" as const, requires: "approval" as const, executed: false as const },
      };
    });

  return {
    version: 1,
    ready: verification.ready && plans.every((plan) => plan.status === "ready"),
    plans,
    problems: [...verification.problems],
  };
}

/**
 * Resumes a persisted set. A verified, applied repository is skipped and never re-proposed or reapplied. A failed
 * repository keeps its dependents blocked, and a state from another manifest is refused without an action.
 */
export function resumeChangeSet(input: { readonly changeSet: ChangeSetManifest; readonly state: ChangeSetRunState }): ChangeSetResume {
  const { changeSet, state } = input;
  const id = changeSetIdOf(changeSet);
  if (state.version !== 1 || state.changeSet !== id) {
    return {
      version: 1,
      state,
      actions: [],
      reapplied: [],
      problems: [{ path: "/changeSet", code: "cross-repo.state-mismatch", message: "The saved state belongs to another change set; start from a fresh plan." }],
    };
  }

  const order = orderChangeSet(changeSet);
  const prior = new Map(state.repositories.map((row) => [row.repository, row] as const));
  const actions: { repository: string; action: ChangeSetResume["actions"][number]["action"]; reason: string }[] = [];
  const actionOf = new Map<string, ChangeSetResume["actions"][number]["action"]>();
  const next = new Map<string, ChangeSetRepositoryState>();

  for (const repoId of [...order.order, ...order.blocked]) {
    const repository = changeSet.repositories.find((entry) => entry.identity.id === repoId)!;
    const change = changeOf(changeSet, repoId)!;
    const saved = prior.get(repoId);
    const dependencies = [...change.dependsOn].sort(byCodePoint);
    const blockedDependency = dependencies.find((dependency) => actionOf.get(dependency) === "blocked");

    if (order.blocked.includes(repoId)) {
      actions.push({ repository: repoId, action: "blocked", reason: "The repository is inside a dependency cycle; fix the graph first." });
      actionOf.set(repoId, "blocked");
      continue;
    }
    if (saved !== undefined && (!sameRepositoryIdentity(saved.identity, repository.identity) || saved.snapshot !== repository.snapshot)) {
      actions.push({ repository: repoId, action: "propose", reason: "The pinned commit, build, or snapshot moved; plan again." });
      actionOf.set(repoId, "propose");
      next.set(repoId, { repository: repoId, identity: repository.identity, snapshot: repository.snapshot, proposal: "pending", verification: "pending", applied: false });
      continue;
    }
    if (saved?.proposal === "failed" || saved?.verification === "failed") {
      actions.push({ repository: repoId, action: "blocked", reason: "The saved proposal or verification failed; a person must clear it." });
      actionOf.set(repoId, "blocked");
      next.set(repoId, saved);
      continue;
    }
    if (blockedDependency !== undefined) {
      actions.push({ repository: repoId, action: "blocked", reason: `Waits for \`${blockedDependency}\`, which is blocked.` });
      actionOf.set(repoId, "blocked");
      if (saved !== undefined) next.set(repoId, saved);
      continue;
    }
    if (saved?.verification === "verified" && saved.applied) {
      actions.push({ repository: repoId, action: "skip", reason: "The verified result is already applied; doing nothing repeats no work." });
      actionOf.set(repoId, "skip");
      next.set(repoId, saved);
      continue;
    }
    if (saved?.proposal === "ready" && saved.verification === "pending") {
      actions.push({ repository: repoId, action: "verify", reason: "The ready proposal needs its checks; no patch is staged again." });
      actionOf.set(repoId, "verify");
      next.set(repoId, saved);
      continue;
    }
    if (saved?.verification === "verified") {
      actions.push({ repository: repoId, action: "verify", reason: "The proposal is verified but not applied; apply it without re-proposing." });
      actionOf.set(repoId, "verify");
      next.set(repoId, saved);
      continue;
    }
    if (saved?.proposal === "ready") {
      actions.push({ repository: repoId, action: "verify", reason: "The saved proposal is ready; verify it again." });
      actionOf.set(repoId, "verify");
      next.set(repoId, saved);
      continue;
    }
    actions.push({ repository: repoId, action: "propose", reason: "The repository has no ready proposal yet." });
    actionOf.set(repoId, "propose");
    next.set(repoId, { repository: repoId, identity: repository.identity, snapshot: repository.snapshot, proposal: "pending", verification: "pending", applied: false });
  }

  return {
    version: 1,
    state: {
      version: 1,
      changeSet: id,
      repositories: [...next.values()].sort((a, b) => byCodePoint(a.repository, b.repository)),
    },
    actions,
    reapplied: [],
    problems: [],
  };
}

/**
 * Invalidates old proposals whose repository moved to another commit, build, or snapshot, and every proposal that
 * depends on one. The returned `valid` list is the only set that may be verified or applied; anything stale must be
 * replanned and checked against the new snapshot.
 */
export function invalidateChangeSet(input: {
  readonly changeSet: ChangeSetManifest;
  readonly proposals: readonly ChangeSetProposal[];
}): ChangeSetInvalidation {
  const { changeSet, proposals } = input;
  const repositories = new Map(changeSet.repositories.map((repository) => [repository.identity.id, repository] as const));
  const changes = new Map(changeSet.changes.map((change) => [change.repository, change] as const));
  const invalid = new Set<string>();
  const stale: ChangeSetStaleProposal[] = [];
  const problems: TaskProblem[] = [];

  for (const proposal of proposals) {
    const repository = repositories.get(proposal.repository.id);
    if (repository === undefined) {
      invalid.add(proposal.repository.id);
      problems.push({
        path: "/repositories",
        code: "cross-repo.repository-unknown",
        message: `The proposal names \`${proposal.repository.id}\`, which the new manifest does not include.`,
      });
      continue;
    }
    if (proposalIsCurrent(proposal, repository)) continue;
    invalid.add(proposal.repository.id);
    stale.push({
      repository: proposal.repository.id,
      from: proposal.repository,
      to: repository.identity,
      fromSnapshot: proposal.snapshot,
      toSnapshot: repository.snapshot,
    });
    const index = changeSet.repositories.findIndex((entry) => entry.identity.id === repository.identity.id);
    const path = proposal.repository.commit !== repository.identity.commit
      ? `/repositories/${index}/identity/commit`
      : proposal.repository.build !== repository.identity.build
        ? `/repositories/${index}/identity/build`
        : `/repositories/${index}/snapshot`;
    problems.push({
      path,
      code: "cross-repo.snapshot-changed",
      message: `Repository \`${repository.identity.id}\` moved; its old proposal must be replanned and checked against the new snapshot.`,
    });
  }

  let grew = true;
  while (grew) {
    grew = false;
    for (const [repository, change] of changes) {
      if (invalid.has(repository)) continue;
      if (!change.dependsOn.some((dependency) => invalid.has(dependency))) continue;
      invalid.add(repository);
      grew = true;
    }
  }

  return {
    version: 1,
    invalidated: [...invalid].sort(byCodePoint),
    stale: stale.sort((a, b) => byCodePoint(a.repository, b.repository)),
    valid: proposals.filter((proposal) => !invalid.has(proposal.repository.id)).sort((a, b) => byCodePoint(a.repository.id, b.repository.id)),
    problems: problems.sort((a, b) => byCodePoint(a.path, b.path)),
  };
}
