import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";

type Node = DefaultTreeAdapterTypes.ChildNode;

/** Walks an HTML fragment in document order, skipping any excluded element's descendants. */
export function* htmlNodes(html: string, exclude?: (tag: string) => boolean): IterableIterator<Node> {
  const pending: Node[] = parseFragment(html).childNodes.reverse();
  while (pending.length > 0) {
    const node = pending.pop()!;
    if ("tagName" in node && exclude?.(node.tagName)) continue;
    yield node;
    if ("childNodes" in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) {
        pending.push(node.childNodes[index]!);
      }
    }
  }
}

/** Returns visible text, optionally leaving out headings already indexed separately. */
export function htmlText(html: string, separator = "", omitHeadings = false): string {
  const text: string[] = [];
  for (const node of htmlNodes(html, (tag) => tag === "script" || tag === "style" || (omitHeadings && /^h[1-6]$/.test(tag)))) {
    if ("value" in node) text.push(node.value);
  }
  return text.join(separator);
}

/** Every anchor href, with HTML character references decoded by the parser. */
export function htmlLinks(html: string): string[] {
  const links: string[] = [];
  for (const node of htmlNodes(html)) {
    if ("tagName" in node && node.tagName === "a") {
      const href = node.attrs.find((attribute) => attribute.name === "href" && attribute.prefix === undefined);
      if (href !== undefined) links.push(href.value);
    }
  }
  return links;
}
