/**
 * The Shareable Verified Semantic Diff (#1629, #1632): a public JSON report and HTML page over one verified change.
 *
 * The report is built against the actual snapshot bytes the change names. Every supplied file is hashed and compared
 * with the envelope's snapshot, so a report can never describe a different copy of the content. Changed Markdown files
 * are compared by heading section, other files by hash, and unchanged public files are listed with the hash both
 * snapshots agree on.
 *
 * The output is public by construction: only paths named in `public` appear, an evidence reference must be a relative
 * path or a credential-free `https:` URL, and no timestamp, host name, or local absolute path is written. A change
 * whose evidence or receipt does not resolve is still reported, and marked incomplete rather than silently verified.
 *
 * Building is synchronous and reads no file, network, clock, or environment.
 */
import type {
  VerifiedDiffShareChange,
  VerifiedDiffShareEvidence,
  VerifiedDiffShareInput,
  VerifiedDiffShareProblem,
  VerifiedDiffShareReport,
  VerifiedDiffShareResult,
  VerifiedDiffShareSection,
  VerifiedDiffShareUnchanged,
} from "../contracts/verification.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { diffMarkdown } from "../versions/diff.ts";
import { readVerificationReceipt } from "../verification/receipt.ts";

/** The only input version this release reads. */
export const VERIFIED_DIFF_SHARE_VERSION = 1;

/** The keys version 1 names; anything else is refused instead of guessed. */
const INPUT_KEYS = ["version", "change", "base", "target", "receipts", "links", "public"] as const;

/** A file whose headings are compared as sections. */
const MARKDOWN = /\.(?:md|markdown|mdx)$/iu;

/** One ATX heading line, with the optional custom id removed from its text. */
const ATX_HEADING = /^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*$/u;
const CUSTOM_ID = /\s*\{[#.][^{}]*\}$/u;

/** A URL scheme other than `https:`. */
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;

/** An object with string values. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An object whose every own value is a string. */
function isStringMap(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

/** A non-empty array of strings. */
function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/**
 * A repository-relative path: no leading slash, no backslash, no empty, `.` or `..` segment. Keeping this rule also
 * keeps every path in a shared report from escaping the repository root.
 */
function relativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** A public evidence reference: a relative path, or an `https:` URL without a user name or password. */
function publicRef(ref: string): boolean {
  if (relativePath(ref)) return true;
  if (!SCHEME.test(ref)) return false;
  try {
    const url = new URL(ref);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

/** Sorts by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The headings of one Markdown text, in document order, without a trailing custom id. */
function headingsOf(text: string): string[] {
  const headings: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/u)) {
    const match = ATX_HEADING.exec(line);
    if (match === null) continue;
    headings.push((match[1] as string).replace(CUSTOM_ID, "").trim());
  }
  return headings;
}

/** The section differences and the target headings that did not change. */
function sectionsOf(path: string, before: string, after: string): {
  readonly sections: readonly VerifiedDiffShareSection[];
  readonly unchangedSections: readonly string[];
} {
  if (!MARKDOWN.test(path)) return { sections: [], unchangedSections: [] };
  const diff = diffMarkdown(before, after);
  const sections: VerifiedDiffShareSection[] = [];
  for (const section of diff.added) {
    sections.push({ kind: "added", heading: section.heading, id: section.id, line: section.newRange.start, after: section.newText });
  }
  for (const section of diff.removed) {
    sections.push({ kind: "removed", heading: section.heading, id: section.id, line: section.oldRange.start, before: section.oldText });
  }
  for (const section of diff.changed) {
    sections.push({
      kind: "changed",
      heading: section.heading,
      id: section.id,
      line: section.newRange.start,
      before: section.oldText,
      after: section.newText,
    });
  }
  for (const section of diff.moved) {
    sections.push({
      kind: "moved",
      heading: section.heading,
      id: section.id,
      line: section.newRange.start,
      before: section.oldText,
      after: section.newText,
    });
  }

  const changedHeadings = new Map<string, number>();
  for (const section of [...diff.added, ...diff.changed, ...diff.moved]) {
    changedHeadings.set(section.heading, (changedHeadings.get(section.heading) ?? 0) + 1);
  }
  const unchangedSections = headingsOf(after).filter((heading) => {
    const count = changedHeadings.get(heading) ?? 0;
    if (count === 0) return true;
    changedHeadings.set(heading, count - 1);
    return false;
  });
  return { sections, unchangedSections };
}

/** One problem, with a JSON Pointer and a sentence that says what to write instead. */
function problem(path: string, code: string, message: string): VerifiedDiffShareProblem {
  return { path, code, message };
}

/** Whether a change has the fields the report reads. */
function usableChange(value: unknown): value is VerifiedDiffShareInput["change"] {
  if (!isRecord(value) || typeof value.id !== "string") return false;
  if (!isRecord(value.source) || !isRecord(value.source.repository) || typeof value.source.path !== "string") return false;
  if (!isRecord(value.base) || typeof value.base.id !== "string" || !isStringMap(value.base.files)) return false;
  if (!isRecord(value.target) || typeof value.target.id !== "string" || !isStringMap(value.target.files)) return false;
  if (!Array.isArray(value.evidence) || !Array.isArray(value.acceptance)) return false;
  return value.evidence.every((entry) => isRecord(entry) && typeof entry.id === "string" && typeof entry.ref === "string" && typeof entry.snapshot === "string");
}

/** Every path the two snapshots know. */
function snapshotPaths(change: VerifiedDiffShareInput["change"]): readonly string[] {
  const paths = new Set([...Object.keys(change.base.files), ...Object.keys(change.target.files)]);
  return [...paths].sort(byCodePoint);
}

/** Rejects an input version 1 does not name and keys it does not own. */
function validateTop(input: VerifiedDiffShareInput): readonly VerifiedDiffShareProblem[] {
  const problems: VerifiedDiffShareProblem[] = [];
  if (!isRecord(input) || input.version !== 1) {
    problems.push(problem("", "verified-diff-share.version", "Set version to 1; this release reads no other version."));
  }
  if (isRecord(input)) {
    for (const key of Object.keys(input)) {
      if (!(INPUT_KEYS as readonly string[]).includes(key)) {
        problems.push(problem(`/${key}`, "verified-diff-share.unknown-key", `Remove /${key}; version 1 does not name that field.`));
      }
    }
  }
  if (!isRecord(input) || !isStringMap(input.base) || !isStringMap(input.target)) {
    problems.push(problem("/base", "verified-diff-share.snapshot", "Supply base and target as objects of file path to text content."));
  }
  if (!isRecord(input) || !Array.isArray(input.receipts) || !Array.isArray(input.links) || !isStringList(input.public)) {
    problems.push(problem("/links", "verified-diff-share.type", "Supply receipts and links as arrays and public as a list of relative paths."));
  }
  if (!isRecord(input) || !usableChange(input.change)) {
    problems.push(problem("/change", "verified-diff-share.change", "Supply a validated ChangeEnvelope as the change."));
  }
  return problems;
}

/** Validates the content maps against the envelope's snapshots and returns the supplied hashes by path. */
function validateContent(
  input: VerifiedDiffShareInput,
  paths: readonly string[],
): { readonly problems: readonly VerifiedDiffShareProblem[]; readonly hashes: ReadonlyMap<string, string> } {
  const problems: VerifiedDiffShareProblem[] = [];
  const hashes = new Map<string, string>();
  const known = new Set(paths);
  for (const side of ["base", "target"] as const) {
    for (const path of Object.keys(input[side]).sort(byCodePoint)) {
      if (!relativePath(path)) {
        problems.push(problem(`/${side}/${path}`, "verified-diff-share.invalid-path", `Write /${side}/${path} as a repository-relative path with forward slashes and no .. segment.`));
        continue;
      }
      if (!known.has(path)) {
        problems.push(problem(`/${side}/${path}`, "verified-diff-share.unexpected-content", `Remove /${side}/${path}; the change's snapshots do not name that path.`));
        continue;
      }
      const hash = sha256(input[side][path] as string);
      hashes.set(`${side}:${path}`, hash);
      const recorded = input.change[side].files[path];
      if (recorded !== hash) {
        problems.push(problem(`/${side}/${path}`, "verified-diff-share.snapshot-hash", `Supply the bytes whose SHA-256 is ${recorded ?? "recorded in the change"}, or update the change.`));
      }
    }
  }
  for (const path of paths) {
    const before = input.change.base.files[path];
    const after = input.change.target.files[path];
    if (before !== after && !hashes.has(`base:${path}`) && before !== undefined) {
      problems.push(problem(`/base/${path}`, "verified-diff-share.missing-content", `Supply the before content for changed path ${path}.`));
    }
    if (before !== after && !hashes.has(`target:${path}`) && after !== undefined) {
      problems.push(problem(`/target/${path}`, "verified-diff-share.missing-content", `Supply the after content for changed path ${path}.`));
    }
  }
  return { problems, hashes };
}

/** Validates the public list and the evidence links. */
function validateSelection(
  input: VerifiedDiffShareInput,
  paths: readonly string[],
  receiptIds: ReadonlySet<string>,
): readonly VerifiedDiffShareProblem[] {
  const problems: VerifiedDiffShareProblem[] = [];
  const known = new Set(paths);
  const publicPaths = new Set<string>();
  for (const [index, path] of input.public.entries()) {
    if (!relativePath(path) || !known.has(path)) {
      problems.push(problem(`/public/${index}`, "verified-diff-share.invalid-path", `Write /public/${index} as a path the change's snapshots name, relative to the repository root.`));
    } else if (publicPaths.has(path)) {
      problems.push(problem(`/public/${index}`, "verified-diff-share.duplicate-path", `Remove the repeated public path ${path}.`));
    }
    publicPaths.add(path);
  }
  const linkPaths = new Set<string>();
  for (const [index, link] of input.links.entries()) {
    if (!isRecord(link) || typeof link.path !== "string" || !isStringList(link.evidence) || !isStringList(link.receipts)) {
      problems.push(problem(`/links/${index}`, "verified-diff-share.type", "Write every link as { path, evidence, receipts } with string lists."));
      continue;
    }
    if (!relativePath(link.path) || !known.has(link.path)) {
      problems.push(problem(`/links/${index}/path`, "verified-diff-share.invalid-path", `Write /links/${index}/path as a path the change's snapshots name.`));
    } else if (linkPaths.has(link.path)) {
      problems.push(problem(`/links/${index}/path`, "verified-diff-share.duplicate-link", `Remove the second link for ${link.path}.`));
    }
    linkPaths.add(link.path);
    for (const [position, id] of [...link.evidence].entries()) {
      if (!input.change.evidence.some((entry) => entry.id === id)) {
        problems.push(problem(`/links/${index}/evidence/${position}`, "verified-diff-share.unknown-evidence", `Cite evidence the change carries, or remove ${id} from the link.`));
      }
    }
    for (const [position, id] of [...link.receipts].entries()) {
      if (!receiptIds.has(id)) {
        problems.push(problem(`/links/${index}/receipts/${position}`, "verified-diff-share.unknown-receipt", `Cite a supplied receipt id, or remove ${id} from the link.`));
      }
    }
  }
  return problems;
}

/** Collects each supplied receipt by id, refusing a duplicate or an invalid receipt. */
function collectReceipts(
  receipts: readonly VerifiedDiffShareInput["receipts"][number][],
): { readonly problems: readonly VerifiedDiffShareProblem[]; readonly byId: ReadonlyMap<string, VerifiedDiffShareInput["receipts"][number]> } {
  const problems: VerifiedDiffShareProblem[] = [];
  const byId = new Map<string, VerifiedDiffShareInput["receipts"][number]>();
  for (const [index, receipt] of receipts.entries()) {
    const read = readVerificationReceipt(receipt);
    if (read.receipt === undefined) {
      const code = read.problems[0]?.code ?? "verification-receipt.type";
      problems.push(problem(`/receipts/${index}`, "verified-diff-share.receipt", `Supply a valid version 1 receipt (${code}).`));
      continue;
    }
    if (byId.has(read.receipt.id)) {
      problems.push(problem(`/receipts/${index}`, "verified-diff-share.duplicate-receipt", `Remove the second receipt with id ${read.receipt.id}.`));
      continue;
    }
    byId.set(read.receipt.id, read.receipt);
  }
  return { problems, byId };
}

/** Builds one public change from the verified snapshot bytes. */
function buildChange(
  path: string,
  input: VerifiedDiffShareInput,
  link: VerifiedDiffShareInput["links"][number] | undefined,
  receipts: ReadonlySet<string>,
): VerifiedDiffShareChange {
  const before = input.change.base.files[path];
  const after = input.change.target.files[path];
  const beforeText = input.base[path] ?? "";
  const afterText = input.target[path] ?? "";
  const { sections, unchangedSections } = sectionsOf(path, beforeText, afterText);
  const change: VerifiedDiffShareChange = {
    path,
    kind: before === undefined ? "added" : after === undefined ? "removed" : "changed",
    source: { path, ...(input.change.source.path === path && input.change.source.span !== undefined && relativePath(input.change.source.span.file) ? { span: input.change.source.span } : {}) },
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
    sections,
    unchangedSections,
    evidence: [],
    receipts: [],
    complete: false,
    missing: [],
  };

  const evidence: VerifiedDiffShareEvidence[] = [];
  const missing: string[] = [];
  const evidenceIds = [...new Set(link?.evidence ?? [])].sort(byCodePoint);
  if (evidenceIds.length === 0) missing.push("evidence");
  for (const id of evidenceIds) {
    const recorded = input.change.evidence.find((entry) => entry.id === id);
    if (recorded === undefined || !publicRef(recorded.ref)) {
      missing.push(`evidence:${id}`);
      continue;
    }
    evidence.push({ id: recorded.id, ref: recorded.ref, snapshot: recorded.snapshot });
  }

  const receiptIds = [...new Set(link?.receipts ?? [])].sort(byCodePoint);
  if (receiptIds.length === 0) missing.push("receipt");
  const linked = receiptIds.filter((id) => receipts.has(id));
  for (const id of receiptIds) {
    if (!receipts.has(id)) missing.push(`receipt:${id}`);
  }

  return {
    ...change,
    evidence,
    receipts: linked,
    complete: missing.length === 0,
    missing: missing.sort(byCodePoint),
  };
}

/** Escapes text for HTML text and attribute values. */
function escapeHtml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&#39;");
}

/** Builds the public report from a verified change and its actual snapshots. */
export function createVerifiedDiffShare(input: VerifiedDiffShareInput): VerifiedDiffShareResult {
  const top = validateTop(input);
  if (top.length > 0) return { problems: top };

  const paths = snapshotPaths(input.change);
  const content = validateContent(input, paths);
  const receipts = collectReceipts(input.receipts);
  const selection = validateSelection(input, paths, new Set(receipts.byId.keys()));
  const problems = [...content.problems, ...receipts.problems, ...selection];
  if (problems.length > 0) return { problems };

  const publicPaths = new Set(input.public);
  const linkByPath = new Map(input.links.map((link) => [link.path, link]));
  const changed: VerifiedDiffShareChange[] = [];
  const unchanged: VerifiedDiffShareUnchanged[] = [];
  for (const path of paths) {
    if (!publicPaths.has(path)) continue;
    const before = input.change.base.files[path];
    const after = input.change.target.files[path];
    if (before === after) {
      unchanged.push({ path, hash: after as string });
      continue;
    }
    changed.push(buildChange(path, input, linkByPath.get(path), new Set(receipts.byId.keys())));
  }

  const body = {
    version: 1 as const,
    source: {
      repository: input.change.source.repository,
      ...(publicPaths.has(input.change.source.path) ? { path: input.change.source.path } : {}),
    },
    base: input.change.base.id,
    target: input.change.target.id,
    complete: changed.every((entry) => entry.complete),
    changes: changed,
    unchanged,
    withheld: paths.length - publicPaths.size,
  };
  return { report: { ...body, id: sha256(canonicalJson(body)) }, problems: [] };
}

/** The report as canonical JSON with one trailing LF; two producers give the same bytes. */
export function verifiedDiffShareJson(report: VerifiedDiffShareReport): string {
  return `${canonicalJson(report)}\n`;
}

/** The report as one deterministic HTML page, with source and receipt links. */
export function verifiedDiffShareHtml(report: VerifiedDiffShareReport): string {
  const status = report.complete ? "complete" : "incomplete";
  const lines: string[] = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>Verified diff · ${escapeHtml(report.source.repository.id)}</title>`,
    "</head>",
    "<body>",
    "<main>",
    "<h1>Verified semantic diff</h1>",
    `<p class="source">Repository <code>${escapeHtml(report.source.repository.id)}</code> at <code>${escapeHtml(report.source.repository.commit)}</code> build <code>${escapeHtml(report.source.repository.build)}</code>${report.source.path === undefined ? "" : `, source <a href="${escapeHtml(report.source.path)}"><code>${escapeHtml(report.source.path)}</code></a>`}</p>`,
    `<p class="status ${status}">${report.complete ? "Every cited evidence and receipt resolved." : "Incomplete: one or more changes do not resolve all of their evidence or receipts."}</p>`,
    `<p class="snapshots">Base <code>${escapeHtml(report.base)}</code> → target <code>${escapeHtml(report.target)}</code></p>`,
    "<section id=\"changes\">",
    "<h2>Changes</h2>",
  ];
  if (report.changes.length === 0) lines.push('<p class="empty">No public path changed.</p>');
  for (const change of report.changes) {
    const line = change.source.span?.line ?? 1;
    lines.push(`<article class="change ${escapeHtml(change.kind)}" id="change-${escapeHtml(change.path)}">`);
    lines.push(`<h3><a href="${escapeHtml(change.source.path)}#L${line}"><code>${escapeHtml(change.path)}</code></a> <span class="kind">${escapeHtml(change.kind)}</span></h3>`);
    if (change.before !== undefined) lines.push(`<p class="hash">before <code>${escapeHtml(change.before)}</code></p>`);
    if (change.after !== undefined) lines.push(`<p class="hash">after <code>${escapeHtml(change.after)}</code></p>`);
    if (change.sections.length > 0) {
      lines.push('<ol class="sections">');
      for (const section of change.sections) {
        lines.push(`<li class="section ${escapeHtml(section.kind)}"><strong>${escapeHtml(section.heading)}</strong> <code>${escapeHtml(section.id)}</code> line ${section.line}`);
        if (section.before !== undefined) lines.push(`<pre class="before">${escapeHtml(section.before)}</pre>`);
        if (section.after !== undefined) lines.push(`<pre class="after">${escapeHtml(section.after)}</pre>`);
        lines.push("</li>");
      }
      lines.push("</ol>");
    }
    if (change.unchangedSections.length > 0) {
      lines.push(`<p class="unchanged-sections">Unchanged sections: ${change.unchangedSections.map((heading) => `<span>${escapeHtml(heading)}</span>`).join(", ")}</p>`);
    }
    if (change.evidence.length > 0) {
      lines.push(`<p class="evidence">Evidence: ${change.evidence.map((entry) => `<a href="${escapeHtml(entry.ref)}"><code>${escapeHtml(entry.id)}</code></a>`).join(", ")}</p>`);
    }
    if (change.receipts.length > 0) {
      lines.push(`<p class="receipts">Receipts: ${change.receipts.map((id) => `<a href="#receipt-${escapeHtml(id)}"><code>${escapeHtml(id)}</code></a>`).join(", ")}</p>`);
    }
    if (!change.complete) {
      lines.push(`<p class="missing">Incomplete: ${change.missing.map((entry) => `<code>${escapeHtml(entry)}</code>`).join(", ")}</p>`);
    }
    lines.push("</article>");
  }
  lines.push("</section>");
  lines.push('<section id="unchanged">');
  lines.push("<h2>Unchanged</h2>");
  if (report.unchanged.length === 0) lines.push('<p class="empty">No public path stayed unchanged.</p>');
  else {
    lines.push("<ul>");
    for (const entry of report.unchanged) {
      lines.push(`<li><code>${escapeHtml(entry.path)}</code> <code>${escapeHtml(entry.hash)}</code></li>`);
    }
    lines.push("</ul>");
  }
  lines.push("</section>");
  lines.push('<section id="receipts">');
  lines.push("<h2>Receipts</h2>");
  const receiptIds = [...new Set(report.changes.flatMap((change) => change.receipts))].sort(byCodePoint);
  if (receiptIds.length === 0) lines.push('<p class="empty">No receipt was cited.</p>');
  else {
    lines.push("<ul>");
    for (const id of receiptIds) lines.push(`<li id="receipt-${escapeHtml(id)}"><code>${escapeHtml(id)}</code></li>`);
    lines.push("</ul>");
  }
  lines.push("</section>");
  lines.push(`<p class="withheld">${report.withheld} snapshot path${report.withheld === 1 ? "" : "s"} withheld from public output.</p>`);
  lines.push("</main>");
  lines.push("</body>");
  lines.push("</html>");
  return `${lines.join("\n")}\n`;
}
