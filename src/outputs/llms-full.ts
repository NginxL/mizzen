import type { Page, Site } from "../contracts/index.ts";
import type { Output, OutputFile } from "../contracts/output.ts";
import { oneLine, readingOrder } from "./reading-order.ts";

/** The file this output writes at the output root. */
const FILE = "llms-full.txt";

/** The body's text as the twin writes it: LF line endings, no blank first or last line. */
function bodyOf(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  while (lines.length > 0 && (lines[0] ?? "").trim() === "") lines.shift();
  while (lines.length > 0 && (lines[lines.length - 1] ?? "").trim() === "") lines.pop();
  return lines.join("\n");
}

/** The page header: its title, then the address an agent can fetch it from. */
function blockOf(page: Page, origin: string): string {
  const header = [`# ${oneLine(page.title)}`, "", `Source: ${origin}${page.url}`].join("\n");
  const body = bodyOf(page.markdown);
  return body === "" ? header : `${header}\n\n${body}`;
}

/**
 * Writes `llms-full.txt`: the site title and summary, then every doc page's Markdown source in reading order. Each page
 * starts with a header naming its title and URL, and pages are separated by `---`. Front matter is already gone from
 * `page.markdown`, and directives stay in their source form, so an agent reads the same text the Markdown twin holds.
 *
 * The URL is absolute when the config sets `url`, and site-relative (with `base`) otherwise. App pages appear nowhere,
 * because they are programs rather than documents. Two builds of the same site write the same bytes.
 */
export const llmsFull: Output = {
  name: "llms-full",
  async run(site: Site): Promise<readonly OutputFile[]> {
    const origin = site.config.url?.replace(/\/+$/, "") ?? "";
    const lines: string[] = [`# ${oneLine(site.config.title)}`];
    const summary = site.config.description === undefined ? "" : oneLine(site.config.description);
    if (summary !== "") lines.push("", `> ${summary}`);

    for (const page of readingOrder(site)) {
      lines.push("", "---", "", blockOf(page, origin));
    }

    return [{ path: FILE, contents: `${lines.join("\n")}\n` }];
  },
};
