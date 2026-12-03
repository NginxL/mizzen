/**
 * The pull-request preview comment (#1941): one stable Markdown payload from one build. The URL comes from the
 * receipt's verified snapshot, and the changed pages, coverage, and failed checks come from the same build. The hidden
 * marker lets an authorized consumer find the comment and update it in place; identical input gives byte-identical
 * text, so a repeated build never churns the comment.
 */
import type { PreviewComment, PreviewCommentInput } from "../contracts/output.ts";
import { byCodePoint, hashOf } from "./build-hash.ts";
import { previewSnapshot } from "./deploy-host.ts";

/** The hidden marker a consumer searches for before creating or updating the preview comment. */
export const PREVIEW_COMMENT_MARKER = "<!-- mizzen:deploy-preview -->";

/** Whether a value is a whole, non-negative count. */
function count(value: number): number {
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

/** Removes duplicates and sorts by code point, so input order cannot change the payload. */
function stable(values: readonly string[]): string[] {
  return [...new Set(values)].sort(byCodePoint);
}

/** The Markdown body of the comment, built only from the receipt and the same build's facts. */
export function previewComment(input: PreviewCommentInput): PreviewComment {
  const snapshot = previewSnapshot(input.receipt);
  const changed = stable(input.changedPages);
  const failed = stable(input.failedChecks);
  const pages = count(input.coverage.pages);
  const covered = Math.min(count(input.coverage.covered), pages);
  const percent = pages === 0 ? 100 : Math.round((covered / pages) * 100);

  const lines = [
    PREVIEW_COMMENT_MARKER,
    "## Deploy preview",
    "",
    snapshot.url === null
      ? "_No preview URL is recorded; the deployment is not verified._"
      : `[Open the preview](${snapshot.url})`,
    "",
    `Build \`${snapshot.buildHash}\` · commit \`${snapshot.commit}\` · task \`${snapshot.task}\``,
    "",
    `**Changed pages:** ${changed.length}`,
    ...(changed.length === 0 ? ["- none"] : changed.map((page) => `- \`${page}\``)),
    "",
    `**Coverage:** ${covered}/${pages} pages (${percent}%)`,
    "",
    `**Failed checks:** ${failed.length}`,
    ...(failed.length === 0 ? ["- none"] : failed.map((check) => `- ${check}`)),
    "",
  ];
  const body = lines.join("\n");
  return { marker: PREVIEW_COMMENT_MARKER, body, hash: hashOf(body) };
}
