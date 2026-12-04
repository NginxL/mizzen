/**
 * Reads a Docsify `_sidebar.md` or `_navbar.md` as a navigation list. A list item becomes a link, a nested list becomes
 * a group, and the order is kept. The `:ignore` link title, a `{docsify-ignore}` marker, a heading, or an item with no
 * link is a Docsify construct the navigation has no equivalent for, so it is reported at its line instead of dropped
 * silently; a link to a route no imported page answers at is reported the same way and left out.
 */
import type { Nodes, Root } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { Diagnostic, NavItem, SourcePos } from "../../contracts/index.ts";

/** A scheme or a protocol-relative URL leaves the site. */
const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu;

/** The Docsify directives a sidebar may write. */
const IGNORE_MARKER = /\{docsify-[a-z-]+\}/gu;

/** What one sidebar conversion found. */
export interface DocsifyNav {
  readonly items: readonly NavItem[];
  readonly diagnostics: readonly Diagnostic[];
}

/** A position at one line of the sidebar. */
function at(file: string, line: number, column: number): SourcePos {
  return { file, line, column, endLine: line, endColumn: column };
}

/** A warning at the start of one sidebar node. */
function finding(file: string, node: Nodes, id: string, message: string): Diagnostic {
  const start = node.position?.start;
  return {
    id,
    severity: "warning",
    message,
    ...(start === undefined ? {} : { pos: at(file, start.line, start.column) }),
  };
}

/** The text a node holds, ignoring links' targets and inline markup. */
function textOf(node: Nodes): string {
  if (node.type === "text" || node.type === "inlineCode" || node.type === "code") return node.value;
  if (!("children" in node)) return "";
  return node.children.map((child) => textOf(child)).join("");
}

/** The first link anywhere under a node. */
function linkOf(node: Nodes): Extract<Nodes, { type: "link" }> | undefined {
  if (node.type === "link") return node;
  if (!("children" in node)) return undefined;
  for (const child of node.children) {
    const found = linkOf(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Every Docsify marker in a label, reported and removed. */
function labelled(file: string, node: Nodes, label: string, diagnostics: Diagnostic[]): string {
  for (const match of label.matchAll(IGNORE_MARKER)) {
    const start = node.position?.start;
    diagnostics.push(
      finding(
        file,
        node,
        "docsify.sidebar-directive",
        `Docsify marker \`${match[0]}\` is removed; the generated navigation lists the entry.`,
      ),
    );
    if (start === undefined) continue;
  }
  return label.replace(IGNORE_MARKER, "").trim();
}

/** One resolved link: an external URL kept as written, or an internal URL the imported pages answer at. */
type Resolve = (route: string) => string | undefined;

/** The entries of one Markdown list. */
function entries(file: string, list: Extract<Nodes, { type: "list" }>, resolve: Resolve, diagnostics: Diagnostic[]): NavItem[] {
  const items: NavItem[] = [];
  for (const item of list.children) {
    if (item.type !== "listItem") continue;
    const paragraph = item.children.find((child) => child.type === "paragraph");
    const link = linkOf(paragraph ?? item);
    const nested = item.children.filter((child): child is Extract<Nodes, { type: "list" }> => child.type === "list");
    const rawTitle = link === undefined ? textOf(paragraph ?? item).trim() : textOf(link).trim();
    const title = labelled(file, link ?? item, rawTitle === "" && link !== undefined ? link.url : rawTitle, diagnostics);

    if (link?.title === ":ignore") {
      diagnostics.push(
        finding(
          file,
          link,
          "docsify.sidebar-directive",
          "the `:ignore` link title skips Docsify's router; the generated navigation keeps the entry with its target.",
        ),
      );
    }

    const children = nested.flatMap((child) => entries(file, child, resolve, diagnostics));
    if (children.length > 0) {
      if (title === "") {
        diagnostics.push(finding(file, item, "docsify.nav", "a group with no title is left out of the navigation."));
        continue;
      }
      if (link !== undefined) {
        diagnostics.push(
          finding(file, link, "docsify.nav-group", `the group title \`${title}\` replaces the link's own target in the generated navigation.`),
        );
      }
      items.push({ title, children: children.flatMap((child) => ("children" in child ? child.children : [child])) });
      continue;
    }

    if (link === undefined) {
      diagnostics.push(finding(file, item, "docsify.nav", "this sidebar entry has no link, so it is left out of the navigation."));
      continue;
    }
    if (EXTERNAL.test(link.url)) {
      items.push({ title, url: link.url });
      continue;
    }
    if (link.url.startsWith("#")) {
      diagnostics.push(finding(file, link, "docsify.nav-link", `\`${link.url}\` is a fragment with no page, so it is left out of the navigation.`));
      continue;
    }
    const url = resolve(link.url);
    if (url === undefined) {
      diagnostics.push(finding(file, link, "docsify.nav-link", `\`${link.url}\` names no imported page; the entry is left out of the navigation.`));
      continue;
    }
    items.push({ title, url });
  }
  return items;
}

/** Reads one sidebar or navbar file into navigation items, keeping its order. */
export function readDocsifyNav(text: string, file: string, resolve: Resolve): DocsifyNav {
  const tree: Root = unified().use(remarkParse).parse(text);
  const diagnostics: Diagnostic[] = [];
  const items: NavItem[] = [];
  for (const node of tree.children) {
    if (node.type === "list") {
      items.push(...entries(file, node, resolve, diagnostics));
      continue;
    }
    if (node.type === "paragraph") continue;
    diagnostics.push(finding(file, node, "docsify.nav", `this ${node.type} has no navigation equivalent; a person must place it.`));
  }
  return { items, diagnostics };
}
