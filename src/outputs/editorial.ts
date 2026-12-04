/**
 * Writes `editorial-queue.json`, and `editorial-queue.html` when the policy asks for it: the owner, state, approval
 * count, comment counts, and schedule of every page under editorial review.
 *
 * A review comment's text and author are private and never reach this output; the queue carries only how many comments
 * are open, stale, or resolved. Pages are sorted by source path, and the totals match the entries, so a consumer can
 * show a filtered view without re-reading the lock.
 */
import type { Site } from "../contracts/content.ts";
import type { SiteEditorial } from "../contracts/editorial.ts";
import type { Output, OutputFile } from "../contracts/output.ts";

/** Escapes the characters that would end an HTML attribute or a text node early. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The report a consumer reads: one object, in a fixed key order. */
function reportOf(site: Site, editorial: SiteEditorial): Record<string, unknown> {
  return {
    version: 1,
    ...(editorial.asOf === undefined ? {} : { asOf: editorial.asOf }),
    preview: editorial.preview,
    counts: editorial.counts,
    entries: editorial.queue,
  };
}

/** The optional HTML table, carrying the same fields as the JSON and none of the comment text. */
function htmlOf(site: Site, editorial: SiteEditorial): string {
  const rows = editorial.queue.map((entry) => {
    const cells = [
      entry.source,
      entry.url,
      entry.state,
      entry.published ? "published" : entry.reason ?? "withheld",
      entry.owner ?? "",
      entry.reviewers.join(", "),
      `${entry.approvals}/${entry.required}`,
      `${entry.comments.open} open, ${entry.comments.stale} stale, ${entry.comments.resolved} resolved`,
      entry.schedule ?? "",
      entry.expires ?? "",
    ];
    return `<tr>${cells.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`;
  });
  return [
    "<!doctype html>",
    `<html lang="${escapeHtml(site.config.lang)}" dir="${escapeHtml(site.config.dir)}">`,
    "<head>",
    '<meta charset="utf-8">',
    "<title>Editorial queue</title>",
    '<meta name="robots" content="noindex">',
    "</head>",
    "<body>",
    "<h1>Editorial queue</h1>",
    `<p>${editorial.counts.total} pages: ${Object.entries(editorial.counts.byState)
      .map(([state, count]) => `${escapeHtml(state)} ${count}`)
      .join(", ")}${editorial.counts.expired === 0 ? "" : `, expired ${editorial.counts.expired}`}.</p>`,
    "<table>",
    "<thead><tr><th>Source</th><th>URL</th><th>State</th><th>Publication</th><th>Owner</th><th>Reviewers</th><th>Approvals</th><th>Comments</th><th>Schedule</th><th>Expires</th></tr></thead>",
    `<tbody>${rows.join("")}</tbody>`,
    "</table>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/** The output that writes the queue. A site with no page under review writes nothing. */
export const editorial: Output = {
  name: "editorial",
  async run(site: Site): Promise<readonly OutputFile[]> {
    const queue = site.editorial;
    if (queue === undefined) return [];
    const files: OutputFile[] = [
      { path: "editorial-queue.json", contents: `${JSON.stringify(reportOf(site, queue), null, 2)}\n` },
    ];
    if (queue.html) files.push({ path: "editorial-queue.html", contents: htmlOf(site, queue) });
    return files;
  },
};
