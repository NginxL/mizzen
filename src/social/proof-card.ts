/**
 * Build the public change proof card (#1631).
 *
 * One validated ChangeEnvelope and one versioned verification proof become a card a reader can share:
 * the repository and commit, the base and target snapshot ids, the declared scope, how many checks
 * passed, and the receipt link. The verification status is derived, never taken from the caller: the
 * receipt must hash to its own proof hash, its verdict must be `proved`, and its before and after
 * files must be exactly the envelope's base and target. Changing either artifact drops the card to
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
import type { VerificationChange } from "../contracts/verification.ts";
import { canonicalJson } from "../data/lock.ts";
import { proofHashMatches } from "../verification/proof.ts";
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
      verdict: receipt.verdict,
      checks: {
        passed: receipt.checks.filter((check) => check.status === "passed").length,
        total: receipt.checks.length,
      },
      problems: verificationProblems,
    },
    receipts: [{ id: receipt.proofHash, ...(link === undefined ? {} : { link }), status }],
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

/** Every reason the receipt does not prove this exact change, in a fixed order. */
function receiptProblems(input: ChangeProofCardInput): readonly ChangeProofCardProblem[] {
  const { envelope, receipt } = input;
  const problems: ChangeProofCardProblem[] = [];
  if (!proofHashMatches(receipt)) {
    problems.push({
      path: "/receipt/proofHash",
      code: "change-proof-card.receipt-hash",
      message: "`receipt.proofHash` must be the SHA-256 of the receipt without that field; rebuild the receipt.",
    });
  }
  if (receipt.verdict !== "proved") {
    problems.push({
      path: "/receipt/verdict",
      code: "change-proof-card.verdict",
      message: "The receipt's verdict must be `proved`; a card cannot claim a change the receipt did not prove.",
    });
  }
  if (receipt.transaction.commit !== envelope.source.repository.commit) {
    problems.push({
      path: "/receipt/transaction/commit",
      code: "change-proof-card.commit",
      message: "The receipt must be bound to the envelope's repository commit; issue it for this change.",
    });
  }
  if (!snapshotsMatch(receipt.transaction.files, envelope.base.files, envelope.target.files)) {
    problems.push({
      path: "/receipt/transaction/files",
      code: "change-proof-card.snapshot",
      message: "The receipt's before and after files must be exactly the envelope's base and target; issue it for this change.",
    });
  }
  return problems;
}

/** True when every base and target path has the receipt's before or after hash and no other path does. */
function snapshotsMatch(
  files: readonly VerificationChange[],
  base: Readonly<Record<string, string>>,
  target: Readonly<Record<string, string>>,
): boolean {
  const changed = new Map(files.map((change) => [change.path, change]));
  const paths = new Set([...Object.keys(base), ...Object.keys(target)]);
  if (paths.size !== changed.size) return false;
  for (const path of paths) {
    const change = changed.get(path);
    if (change === undefined || change.before !== (base[path] ?? null) || change.after !== (target[path] ?? null)) return false;
  }
  return true;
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
