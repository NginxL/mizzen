/**
 * The Public Proof Explainer (#1665, #1670, #1672): one versioned receipt, the assertions it is meant to back, and
 * the limitations the author states become a shareable JSON and Markdown explanation.
 *
 * Every status is derived from the receipt the caller supplied. A passed check proves the assertion it backs; a
 * failed check fails; a skipped or unrun check is unexecuted; a check the receipt does not record, or no check at
 * all, is missing. The receipt must read and hash to its own id, so an edited or stale receipt backs nothing. A
 * limitation is explicit and is never closed by absence.
 *
 * Only ids named in `public` are rendered; a withheld statement never reaches either rendering. Building is
 * synchronous and reads no file, network, clock, or environment.
 */
import type {
  ProofExplainer,
  ProofExplainerAssertionInput,
  ProofExplainerClaim,
  ProofExplainerCounts,
  ProofExplainerInput,
  ProofExplainerLimitation,
  ProofExplainerLimitationInput,
  ProofExplainerProblem,
  ProofExplainerResult,
} from "../contracts/proof-explainer.ts";
import type { VerificationReceiptCheck } from "../contracts/verification.ts";
import { PROOF_EXPLAINER_VERSION } from "../contracts/version.ts";
import { canonicalJson } from "../data/canonical.ts";
import { readVerificationReceipt } from "./receipt.ts";

/** The only input version this release reads. */
const VERSION = 1;

/** The keys version 1 names; anything else is refused instead of guessed. */
const INPUT_KEYS: readonly string[] = ["version", "receipt", "public", "assertions", "limitations"];

/** A plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A non-empty string after trimming. */
function text(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Sorts by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A problem at one JSON Pointer. */
function at(path: string, code: string, message: string): ProofExplainerProblem {
  return { path, code, message };
}

/** Reads the assertion list, refusing every entry that would render an empty or untyped claim. */
function readAssertions(value: unknown, problems: ProofExplainerProblem[]): ProofExplainerAssertionInput[] {
  if (!Array.isArray(value)) {
    problems.push(at("/assertions", "proof-explainer.type", "`assertions` must be a list of `{ id, statement, check? }` objects."));
    return [];
  }
  const entries: ProofExplainerAssertionInput[] = [];
  value.forEach((entry, index) => {
    const path = `/assertions/${index}`;
    if (!isRecord(entry)) {
      problems.push(at(path, "proof-explainer.assertion", "An assertion must be an object with a non-empty `id` and `statement`."));
      return;
    }
    let valid = true;
    if (!text(entry.id)) {
      problems.push(at(`${path}/id`, "proof-explainer.assertion", "An assertion id must be a non-empty string."));
      valid = false;
    }
    if (!text(entry.statement)) {
      problems.push(at(`${path}/statement`, "proof-explainer.assertion", "An assertion statement must be a non-empty string."));
      valid = false;
    }
    if (entry.check !== undefined && !text(entry.check)) {
      problems.push(at(`${path}/check`, "proof-explainer.assertion", "An assertion check must be a non-empty receipt check id."));
      valid = false;
    }
    if (valid) {
      entries.push({
        id: entry.id as string,
        statement: entry.statement as string,
        ...(entry.check === undefined ? {} : { check: entry.check as string }),
      });
    }
  });
  return entries;
}

/** Reads the explicit limitations, refusing every entry that would render an empty limitation. */
function readLimitations(value: unknown, problems: ProofExplainerProblem[]): ProofExplainerLimitationInput[] {
  if (!Array.isArray(value)) {
    problems.push(at("/limitations", "proof-explainer.type", "`limitations` must be a list of `{ id, statement, needs? }` objects."));
    return [];
  }
  const entries: ProofExplainerLimitationInput[] = [];
  value.forEach((entry, index) => {
    const path = `/limitations/${index}`;
    if (!isRecord(entry)) {
      problems.push(at(path, "proof-explainer.limitation", "A limitation must be an object with a non-empty `id` and `statement`."));
      return;
    }
    let valid = true;
    if (!text(entry.id)) {
      problems.push(at(`${path}/id`, "proof-explainer.limitation", "A limitation id must be a non-empty string."));
      valid = false;
    }
    if (!text(entry.statement)) {
      problems.push(at(`${path}/statement`, "proof-explainer.limitation", "A limitation statement must be a non-empty string."));
      valid = false;
    }
    if (entry.needs !== undefined && !text(entry.needs)) {
      problems.push(at(`${path}/needs`, "proof-explainer.limitation", "A limitation `needs` must be a non-empty string."));
      valid = false;
    }
    if (valid) {
      entries.push({
        id: entry.id as string,
        statement: entry.statement as string,
        ...(entry.needs === undefined ? {} : { needs: entry.needs as string }),
      });
    }
  });
  return entries;
}

/** Reads `public`, refusing a repeat, an unknown id, and a value that is not a non-empty string. */
function readPublic(value: unknown, known: ReadonlySet<string>, problems: ProofExplainerProblem[]): string[] {
  if (!Array.isArray(value)) {
    problems.push(at("/public", "proof-explainer.type", "`public` must be a list of assertion and limitation ids."));
    return [];
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  value.forEach((entry, index) => {
    const path = `/public/${index}`;
    if (!text(entry)) {
      problems.push(at(path, "proof-explainer.type", "A public id must be a non-empty string."));
      return;
    }
    if (seen.has(entry)) {
      problems.push(at(path, "proof-explainer.duplicate-public", `\`${entry}\` is listed twice; keep one copy.`));
      return;
    }
    seen.add(entry);
    if (!known.has(entry)) {
      problems.push(at(path, "proof-explainer.unknown-public", `\`${entry}\` names no assertion or limitation; add it or remove it from \`public\`.`));
      return;
    }
    ids.push(entry);
  });
  return ids;
}

/** One public assertion, with its status derived from the receipt check it names. */
function claimOf(assertion: ProofExplainerAssertionInput, checks: ReadonlyMap<string, VerificationReceiptCheck>): ProofExplainerClaim {
  const check = assertion.check;
  const recorded = check === undefined ? undefined : checks.get(check);
  const common = {
    id: assertion.id,
    statement: assertion.statement,
    ...(check === undefined ? {} : { check }),
    ...(recorded === undefined ? {} : { observed: recorded.status }),
  };
  if (recorded === undefined) {
    return {
      ...common,
      status: "missing",
      reason: check === undefined
        ? "The assertion names no receipt check, so nothing backs it."
        : `The receipt records no check \`${check}\`, so the assertion is missing.`,
    };
  }
  if (recorded.status === "passed") {
    return { ...common, status: "proved", reason: `The receipt records check \`${check}\` as passed.` };
  }
  if (recorded.status === "failed") {
    return { ...common, status: "failed", reason: `The receipt records check \`${check}\` as failed; the assertion is not proved.` };
  }
  return {
    ...common,
    status: "unexecuted",
    reason: `The receipt records check \`${check}\` as ${recorded.status}; the assertion is unexecuted.`,
  };
}

/** Counts the public claims by status, plus the withheld rows. */
function countsOf(
  claims: readonly ProofExplainerClaim[],
  limitations: readonly ProofExplainerLimitation[],
  withheldClaims: number,
  withheldLimitations: number,
): ProofExplainerCounts {
  const count = (status: ProofExplainerClaim["status"]): number => claims.filter((claim) => claim.status === status).length;
  return {
    claims: claims.length,
    proved: count("proved"),
    failed: count("failed"),
    missing: count("missing"),
    unexecuted: count("unexecuted"),
    limitations: limitations.length,
    withheldClaims,
    withheldLimitations,
  };
}

/**
 * Builds the public explanation. A malformed input or a receipt that does not read and hash to its own id returns
 * problems and no explainer, so nothing is explained over evidence that is not the record it claims to be.
 */
export function createProofExplainer(input: ProofExplainerInput): ProofExplainerResult {
  if (!isRecord(input)) {
    return { problems: [at("", "proof-explainer.version", "The input must be an object with `version` 1.")] };
  }
  const problems: ProofExplainerProblem[] = [];
  for (const key of Object.keys(input)) {
    if (!INPUT_KEYS.includes(key)) {
      problems.push(at(`/${key}`, "proof-explainer.unknown-key", `Unknown field \`${key}\`; remove it or use a field version 1 names.`));
    }
  }
  if (input.version !== VERSION) {
    problems.push(at("/version", "proof-explainer.version", "Only proof-explainer version 1 is supported; set `version` to 1."));
  }

  const assertions = readAssertions(input.assertions, problems);
  const limitations = readLimitations(input.limitations, problems);
  const seen = new Set<string>();
  const checkDuplicate = (id: string, path: string): void => {
    if (seen.has(id)) {
      problems.push(at(path, "proof-explainer.duplicate-id", `\`${id}\` is used twice; keep one assertion or limitation per id.`));
    }
    seen.add(id);
  };
  assertions.forEach((entry, index) => checkDuplicate(entry.id, `/assertions/${index}/id`));
  limitations.forEach((entry, index) => checkDuplicate(entry.id, `/limitations/${index}/id`));

  const publicIds = readPublic(input.public, seen, problems);
  if (problems.length > 0) return { problems: problems.sort(byProblem) };

  const read = readVerificationReceipt(input.receipt);
  if (read.receipt === undefined) {
    return {
      problems: [at("/receipt", "proof-explainer.receipt", "The receipt must be a readable version-1 receipt that hashes to its own id before it can back a claim.")],
    };
  }
  const receipt = read.receipt;
  const checks = new Map(receipt.checks.map((check) => [check.id, check]));
  const isPublic = new Set(publicIds);

  const claims = assertions
    .filter((assertion) => isPublic.has(assertion.id))
    .map((assertion) => claimOf(assertion, checks))
    .sort((a, b) => byCodePoint(a.id, b.id));
  const publicLimitations: ProofExplainerLimitation[] = limitations
    .filter((limitation) => isPublic.has(limitation.id))
    .map((limitation) => ({ ...limitation }))
    .sort((a, b) => byCodePoint(a.id, b.id));

  return {
    explainer: {
      version: PROOF_EXPLAINER_VERSION,
      format: "mizzen-proof-explainer",
      receipt: {
        id: receipt.id,
        subject: {
          kind: receipt.subject.kind,
          id: receipt.subject.id,
          snapshot: receipt.subject.snapshot,
        },
        checks: {
          passed: receipt.checks.filter((check) => check.status === "passed").length,
          total: receipt.checks.length,
        },
      },
      claims,
      limitations: publicLimitations,
      counts: countsOf(claims, publicLimitations, assertions.length - claims.length, limitations.length - publicLimitations.length),
    },
    problems: [],
  };
}

/** Problems sorted by pointer, then code, then message, so the caller's order never reaches the output. */
function byProblem(a: ProofExplainerProblem, b: ProofExplainerProblem): number {
  return byCodePoint(a.path, b.path) || byCodePoint(a.code, b.code) || byCodePoint(a.message, b.message);
}

/** The explainer as canonical JSON and one trailing line feed. */
export function proofExplainerJson(explainer: ProofExplainer): string {
  return `${canonicalJson(explainer)}\n`;
}

/** Collapses a statement or `needs` sentence onto one Markdown line. */
function oneLine(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

/** The explainer as one deterministic Markdown page built from the same object as the JSON. */
export function proofExplainerMarkdown(explainer: ProofExplainer): string {
  const { counts, receipt } = explainer;
  const lines = [
    "# Proof explanation",
    "",
    `Subject: ${receipt.subject.kind} \`${receipt.subject.id}\``,
    `Snapshot: \`${receipt.subject.snapshot}\``,
    `Receipt: \`${receipt.id}\``,
    `Receipt checks: ${receipt.checks.passed} of ${receipt.checks.total} passed`,
    "",
    `Claims: ${counts.proved} proved, ${counts.failed} failed, ${counts.missing} missing, ${counts.unexecuted} unexecuted`,
    `Limitations: ${counts.limitations}`,
    `Withheld: claims ${counts.withheldClaims}, limitations ${counts.withheldLimitations}`,
  ];
  if (explainer.claims.length > 0) {
    lines.push("", "## Claims");
    for (const claim of explainer.claims) {
      lines.push("", `### \`${claim.id}\` — ${claim.status}`, "", oneLine(claim.statement), "", `Reason: ${claim.reason}`);
    }
  }
  if (explainer.limitations.length > 0) {
    lines.push("", "## Limitations");
    for (const limitation of explainer.limitations) {
      lines.push("", `### \`${limitation.id}\``, "", oneLine(limitation.statement));
      if (limitation.needs !== undefined) lines.push("", `Needs: ${oneLine(limitation.needs)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
