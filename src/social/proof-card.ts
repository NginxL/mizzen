/**
 * Build the public change proof card (#1631).
 *
 * One validated ChangeEnvelope and one versioned verification receipt become a card a reader can
 * share: the repository and commit, the base and target snapshot ids, the declared scope, how many
 * checks passed, and the receipt link. The verification status is derived, never taken from the
 * caller. The receipt must read and hash to its own id, every artifact byte it names must be
 * supplied, every required check must have passed, its subject id must be the envelope id (which
 * binds the repository commit), its subject snapshot must be the envelope target, and the receipt
 * must require every envelope acceptance check. Changing either artifact drops the card to
 * `unverified` instead of keeping a stale badge.
 *
 * The builder is a public filter as well as a renderer. It copies no evidence reference, check
 * command, raw output, failure message, task goal, or file path: base and target become a snapshot id
 * and a file count, a local absolute scope reference is left out, and a receipt link that is not a
 * public https URL or a site-relative path is omitted with a positioned problem.
 *
 * Building is synchronous and local: no clock, network, or file read, and the same input in any order
 * gives the same canonical JSON and the same SVG bytes.
 */
import type {
  ChangeProofCard,
  ChangeProofCardInput,
  ChangeProofCardProblem,
  ChangeProofCardScope,
  ChangeProofCardStatus,
} from "../contracts/change-proof-card.ts";
import type { VerificationReceiptProblem } from "../contracts/verification.ts";
import { canonicalJson } from "../data/lock.ts";
import { verifyVerificationReceipt } from "../verification/receipt.ts";
import { escapeXml } from "./xml.ts";

/** Prefixes of a machine-local absolute path this card refuses to publish. */
const LOCAL_PREFIXES = ["/Users/", "/home/", "/private/", "/var/", "/tmp/", "/root/", "/opt/", "/mnt/", "/srv/", "/Volumes/"];

/** The public card for one change and its receipt. */
export function proofCardOf(input: ChangeProofCardInput): ChangeProofCard {
  const { envelope, receipt } = input;
  const verificationProblems = receiptProblems(input);
  const status: ChangeProofCardStatus = verificationProblems.length === 0 ? "verified" : "unverified";
  const problems: ChangeProofCardProblem[] = [];
  const link = publicLink(input.link);
  if (link === undefined) {
    problems.push({
      path: "/link",
      code: "change-proof-card.link",
      message: "`link` must be a public https URL or a site-relative path; the card omits it.",
    });
  }
  const scope: ChangeProofCardScope = {
    pages: publicReferences(envelope.scope.pages),
    blocks: publicReferences(envelope.scope.blocks),
    symbols: publicReferences(envelope.scope.symbols),
    records: publicReferences(envelope.scope.records),
    files: envelope.scope.files.length,
  };
  return {
    version: 1,
    format: "mizzen-change-proof-card",
    change: {
      id: envelope.id,
      repository: envelope.source.repository,
      base: { id: envelope.base.id, files: Object.keys(envelope.base.files).length },
      target: { id: envelope.target.id, files: Object.keys(envelope.target.files).length },
      scope,
    },
    verification: {
      status,
      checks: {
        passed: receipt.checks.filter((check) => check.status === "passed").length,
        total: receipt.checks.length,
      },
      problems: verificationProblems,
    },
    receipts: [{ id: receipt.id, ...(link === undefined ? {} : { link }), status }],
    problems,
  };
}

/** The card as canonical JSON and one trailing line feed. */
export function changeProofCardJson(card: ChangeProofCard): string {
  return `${canonicalJson(card)}\n`;
}

/** The card as one fixed-size SVG picture with no external asset, font, or script. */
export function changeProofCardSvg(card: ChangeProofCard): string {
  const status = card.verification.status;
  const lines = [
    `repository: ${card.change.repository.id} @ ${card.change.repository.commit}`,
    `change: ${card.change.id}`,
    `base: ${card.change.base.id} (${fileCount(card.change.base.files)})`,
    `target: ${card.change.target.id} (${fileCount(card.change.target.files)})`,
    `scope: ${scopeText(card.change.scope)}`,
    `checks: ${card.verification.checks.passed} of ${card.verification.checks.total} passed`,
    ...card.receipts.map((receipt) => `receipt: ${receipt.id}${receipt.link === undefined ? "" : ` ${receipt.link}`}`),
    ...card.verification.problems.map((problem) => `not proved: ${problem.code}`),
    ...card.problems.map((problem) => `withheld: ${problem.code}`),
  ];
  const body = lines
    .map((line, index) => `<text x="64" y="${260 + index * 34}" font-size="20">${escapeXml(line)}</text>`)
    .join("\n      ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${escapeXml(`Change proof card: ${status}`)}">
  <rect width="1200" height="630" fill="#ffffff"/>
  <g font-family="sans-serif" fill="#111111">
      <text x="64" y="96" font-size="28" font-weight="bold">Change proof</text>
      <text x="64" y="168" font-size="56" font-weight="bold">${status}</text>
      ${body}
  </g>
</svg>
`;
}

/** Every reason the receipt does not prove this change, in a fixed order. */
function receiptProblems(input: ChangeProofCardInput): readonly ChangeProofCardProblem[] {
  const { envelope, receipt } = input;
  const verified = verifyVerificationReceipt(receipt, input.artifacts ?? {});
  const problems: ChangeProofCardProblem[] = verified.problems.map(cardProblemOf);

  if (receipt.subject.id !== envelope.id) {
    problems.push({
      path: "/receipt/subject/id",
      code: "change-proof-card.subject",
      message: "`receipt.subject.id` must be the envelope id; a receipt for another change cannot prove this one.",
    });
  }
  if (receipt.subject.snapshot !== envelope.target.id) {
    problems.push({
      path: "/receipt/subject/snapshot",
      code: "change-proof-card.subject",
      message: "`receipt.subject.snapshot` must be the envelope's target snapshot; issue the receipt for this change.",
    });
  }
  const required = new Set(receipt.required);
  const missing = envelope.acceptance.map((acceptance) => acceptance.check).filter((check) => !required.has(check));
  if (missing.length > 0) {
    problems.push({
      path: "/receipt/required",
      code: "change-proof-card.check",
      message: "`receipt.required` must name every acceptance check the envelope relies on; add the missing checks.",
    });
  }
  return problems;
}

/** One receipt problem as a stable card problem with a fixed message; no receipt text or path is copied. */
function cardProblemOf(problem: VerificationReceiptProblem): ChangeProofCardProblem {
  const path = `/receipt${problem.path}`;
  if (problem.code === "verification-receipt.check-failed" || problem.code === "verification-receipt.check-incomplete") {
    return {
      path,
      code: "change-proof-card.check",
      message: "Every required check must be recorded as passed before a change is verified.",
    };
  }
  if (problem.code === "verification-receipt.missing-content" || problem.code === "verification-receipt.content-mismatch") {
    return {
      path,
      code: "change-proof-card.artifact",
      message: "Every artifact the receipt names must be supplied with the recorded byte length and SHA-256.",
    };
  }
  return {
    path,
    code: "change-proof-card.receipt",
    message: "The receipt must read, hash to its own id, and pass every shape check before it can prove a change.",
  };
}

/** Every scope reference this card may publish, sorted and without a local absolute path. */
function publicReferences(values: readonly string[]): readonly string[] {
  return values
    .map((value) => value.trim())
    .filter((value) => value !== "" && publicReference(value))
    .sort(compare);
}

/** True when `value` is not a machine-local path and holds no control character or `..` segment. */
function publicReference(value: string): boolean {
  return !hasControl(value) && !value.includes("\\") && !value.split("/").includes("..") && !local(value);
}

/** True when `value` names a path on this machine rather than a public reference. */
function local(value: string): boolean {
  return LOCAL_PREFIXES.some((prefix) => value.startsWith(prefix)) || /^[A-Za-z]:[\\/]/u.test(value);
}

/** True when `value` is a public `https` URL or a site-relative path without credentials. */
function publicLink(value: string): string | undefined {
  const link = value.trim();
  if (!publicReference(link)) return undefined;
  if (link.startsWith("https://")) {
    return /^https:\/\/[^\s/@]+(?::[0-9]+)?(?:\/[^\s]*)?$/u.test(link) ? link : undefined;
  }
  return link.startsWith("/") || link.startsWith("./") ? link : undefined;
}

/** True when `value` holds a control character. */
function hasControl(value: string): boolean {
  return /[\u0000-\u001f\u007f]/u.test(value);
}

/** `n files`, or `1 file`. */
function fileCount(count: number): string {
  return `${count} ${count === 1 ? "file" : "files"}`;
}

/** The scope as one line: the non-empty reference lists and the file count. */
function scopeText(scope: ChangeProofCardScope): string {
  const parts = [
    listText("pages", scope.pages),
    listText("blocks", scope.blocks),
    listText("symbols", scope.symbols),
    listText("records", scope.records),
    `files ${scope.files}`,
  ];
  return parts.filter((part) => part !== "").join("; ");
}

/** `name value, value`, or empty when the list is empty. */
function listText(name: string, values: readonly string[]): string {
  return values.length === 0 ? "" : `${name} ${values.join(", ")}`;
}

/** Compares strings by code point so every platform sorts alike. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
