import type { Nodes, Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { Diagnostic } from "../contracts/diagnostic.ts";
import { offsetPositions } from "./parse.ts";
import { isExampleMeta } from "./plugins/example-fence.ts";
import { plugin as slug } from "./plugins/slug.ts";

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMdx).freeze();
const headings = unified().use(slug).freeze();
const BUILTINS = /^import[ \t]+\{[ \t]*(?:Badge|Note)(?:[ \t]*,[ \t]*(?:Badge|Note))?[ \t]*\}[ \t]+from[ \t]+(['"])mizzen:components\1[ \t]*;?$/;
const LOCAL_MEDIA = /^(?!\/\/)(?:\/?[\w.-]+)(?:\/[\w.-]+)*$/u;
const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i;

type Result = { readonly diagnostics: readonly Diagnostic[] } &
  ({ readonly tree: Root; readonly markdown: string } | { readonly tree?: undefined });

/** Parse and lower the subset to ordinary mdast. No module resolution, evaluation, or MDX compiler is involved. */
export function lowerMdx(body: string, file: string, bodyLine: number): Result {
  const diagnostics: Diagnostic[] = [];
  function reject(kind: string, message: string, position?: Nodes["position"]): void {
    diagnostics.push({
      id: `mdx.${kind}`,
      severity: "error",
      message,
      pos: {
        file,
        line: bodyLine + (position?.start.line ?? 1) - 1,
        column: position?.start.column ?? 1,
        endLine: bodyLine + (position?.end.line ?? 1) - 1,
        endColumn: position?.end.column ?? 1,
      },
    });
  }

  let tree: Root;
  try {
    tree = parser.parse(body);
  } catch (error) {
    const cause = error as { line?: number; column?: number; message?: string };
    const point = { line: cause.line ?? 1, column: cause.column ?? 1 };
    reject("syntax", cause.message ?? "Cannot parse MDX.", { start: point, end: point });
    return { diagnostics };
  }

  const imageDefinitions = new Set<string>();
  function collectImages(node: Nodes): void {
    if (node.type === "imageReference") imageDefinitions.add(node.identifier);
    if ("children" in node) node.children.forEach(collectImages);
  }
  collectImages(tree);

  const edits: { start: number; end: number; text: string }[] = [];
  function lower(node: Nodes): Nodes[] {
    const position = node.position;
    const start = position?.start.offset ?? 0;
    const end = position?.end.offset ?? start;
    const written = body.slice(start, end);
    switch (node.type) {
      case "mdxjsEsm":
        if (!BUILTINS.test(written)) {
          reject("import", "Only named Badge and Note imports from 'mizzen:components' are allowed.", position);
        }
        edits.push({ start, end, text: "" });
        return [];
      case "mdxFlowExpression":
      case "mdxTextExpression":
        reject("expression", "JavaScript expressions are outside the MDX subset.", position);
        return [];
      case "html":
        reject("component", "Raw HTML is outside the MDX subset.", position);
        return [];
      case "code":
        if (isExampleMeta(node.meta)) reject("example", "Executable example fences are outside the MDX subset.", position);
        break;
      case "mdxJsxFlowElement":
      case "mdxJsxTextElement": {
        const flow = node.type === "mdxJsxFlowElement";
        const note = node.name === "Note" && flow;
        const prop = node.attributes[0];
        if ((!note && node.name !== "Badge") || node.attributes.length !== 1 || prop?.type !== "mdxJsxAttribute"
          || prop.name !== (note ? "text" : "label") || typeof prop.value !== "string"
          || prop.value.trim() === "" || !written.endsWith("/>") || /[\r\n]/.test(written) || node.children.length > 0) {
          reject("component", 'Use <Badge label="…" /> or a standalone <Note text="…" /> with a single quoted string.', position);
          return [];
        }
        const loc = () => position === undefined ? {} : { position: structuredClone(position) };
        const text = { type: "text" as const, value: prop.value, ...loc() };
        const inline = note ? text : { type: "strong" as const, children: [text], ...loc() };
        const paragraph = { type: "paragraph" as const, children: [inline], ...loc() };
        // References encode punctuation as text even when the twin is parsed again as Markdown.
        const literal = Array.from(prop.value, (char) => `&#${char.codePointAt(0)};`).join("");
        edits.push({ start, end, text: note ? `> ${literal}` : `**${literal}**` });
        return [note ? { type: "blockquote", children: [paragraph], ...loc() } : flow ? paragraph : inline];
      }
      case "image":
      case "link":
      case "definition": {
        const image = node.type === "image" || (node.type === "definition" && imageDefinitions.has(node.identifier));
        if (image && !LOCAL_MEDIA.test(node.url)) {
          reject("network", "Image sources must be local paths without a scheme, query, or fragment.", position);
        } else if (!image && !SAFE_LINK.test(node.url) && /^(?:[^/?#]*:|\/\/)|[\\\u0000-\u0020]/u.test(node.url)) {
          reject("url", "Use a local link or an http, https, or mailto link.", position);
        }
        break;
      }
    }
    if ("children" in node) {
      // Lowering replaces extension nodes with their ordinary mdast equivalents in the same context.
      return [{ ...node, children: node.children.flatMap(lower) } as Nodes];
    }
    return [node];
  }
  tree = lower(tree)[0] as Root;
  if (diagnostics.length > 0) return { diagnostics };
  let markdown = "";
  let cursor = 0;
  for (const { start, end, text } of edits) {
    markdown += body.slice(cursor, start) + text;
    cursor = end;
  }
  markdown += body.slice(cursor);
  headings.runSync(tree);
  offsetPositions(tree, bodyLine - 1);
  return { tree, markdown, diagnostics };
}
