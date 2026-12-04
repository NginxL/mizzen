import type { Diagnostic } from "../contracts/diagnostic.ts";
import type { RedirectFormat, RedirectFormatInput, RedirectFormatResult, RedirectRule } from "../contracts/redirect-formats.ts";
import type { SourcePos } from "../contracts/source.ts";
import { sitePath, splitRedirectTarget } from "../outputs/redirects.ts";
import { JsonPositionError, member, parseJsonWithPositions, type JsonNode } from "../surface/json-pos.ts";
import { accuracyReport } from "./accuracy.ts";

type Report = (id: string, message: string, pos: SourcePos) => void;
type Candidate = Pick<RedirectRule, "pos" | "shadowsAssets"> & {
  readonly source: unknown;
  readonly destination: unknown;
  readonly status: unknown;
};

function linePos(file: string, line = 1, column = 1, endColumn = column): SourcePos {
  return { file, line, column, endLine: line, endColumn };
}

function textRules(input: RedirectFormatInput, report: Report): Candidate[] {
  const rules: Candidate[] = [];
  for (const [index, line] of input.text.split(/\r\n?|\n/).entries()) {
    const text = line.trim();
    if (text === "" || text.startsWith("#")) continue;
    const column = line.length - line.trimStart().length + 1;
    const pos = linePos(input.file, index + 1, column, column + text.length - 1);
    const [source, destination, code, ...rest] = text.split(/[ \t]+/);
    const netlify = input.from === "netlify";
    if (destination === undefined || rest.length > 0 || (code !== undefined && !(netlify ? /^\d{3}!?$/ : /^\d{3}$/).test(code))) {
      report("unsupported-rule", "Expected a literal source, destination, and optional redirect status without conditions.", pos);
      continue;
    }
    const status = code === undefined ? (netlify ? 301 : 302) : Number.parseInt(code, 10);
    rules.push({ source, destination, status, shadowsAssets: !netlify || code?.endsWith("!") === true, pos });
  }
  return rules;
}

function jsonRules(input: RedirectFormatInput, report: Report): Candidate[] {
  let root: JsonNode;
  try {
    root = parseJsonWithPositions(input.text, input.file, true);
  } catch (error) {
    if (!(error instanceof JsonPositionError)) throw error;
    report("invalid-json", error.message, error.pos);
    return [];
  }
  if (root.members === undefined) {
    report("invalid-json", "Expected a Vercel configuration object.", root.span);
    return [];
  }
  for (const [key, value] of root.members) {
    if (key === "redirects" || key === "$schema") continue;
    report("unsupported-setting", `Vercel setting ${JSON.stringify(key)} is outside the redirect format.`, value.keySpan ?? value.span);
  }
  const redirects = member(root, "redirects");
  if (redirects === undefined) return [];
  if (redirects.items === undefined) {
    report("invalid-json", "Expected a redirects array.", redirects.span);
    return [];
  }
  const rules: Candidate[] = [];
  for (const item of redirects.items) {
    const keys = item.members?.keys();
    const permanent = item.members?.get("permanent");
    const statusCode = item.members?.get("statusCode");
    if (keys === undefined || [...keys].some((key) => !["source", "destination", "permanent", "statusCode"].includes(key)) ||
        (permanent !== undefined && (typeof permanent.value !== "boolean" || statusCode !== undefined))) {
      report("unsupported-rule", "Expected an unconditional Vercel redirect with at most one status field.", item.span);
      continue;
    }
    const status = statusCode === undefined ? (permanent?.value === false ? 307 : 308) : statusCode.value;
    rules.push({ source: member(item, "source")?.value, destination: member(item, "destination")?.value, status,
      shadowsAssets: true, pos: item.span });
  }
  return rules;
}

function literalPath(path: string): boolean {
  return /^\/(?:[a-z\d._~-]+\/)*[a-z\d._~-]*$/i.test(path) && !path.split("/").some((segment) => segment === "." || segment === "..");
}

function destinationAt(value: string, base: string): string | undefined {
  if (/[\s\p{Cc}\\*<>"`]|:[a-z_]/iu.test(value.replace(/^https:/i, ""))) return undefined;
  const [path, suffix] = splitRedirectTarget(value);
  if (literalPath(path)) return sitePath(path, base) + suffix;
  if (!/^https:\/\/[^/]+(?:\/.*)?$/i.test(path)) return undefined;
  const url = URL.parse(value);
  if (url === null || url.username !== "" || url.password !== "") return undefined;
  const slash = path.indexOf("/", "https://".length);
  return slash === -1 || literalPath(path.slice(slash)) ? value : undefined;
}

function supportsStatus(format: RedirectFormat, status: unknown): status is RedirectRule["status"] {
  return status === 301 || status === 302 || (format !== "netlify" && (status === 303 || status === 307 || status === 308));
}

function queryPolicy(format: RedirectFormat, destination: string): RedirectRule["query"] {
  const suffix = splitRedirectTarget(destination)[1];
  if (!/^\?[^#]+/.test(suffix)) return "forward";
  if (format === "cloudflare") return "replace";
  return format === "vercel" ? "merge" : "netlify-native";
}

function targetRoute(destination: string, origin: string | undefined): string | undefined {
  if (destination.startsWith("/")) return splitRedirectTarget(destination)[0];
  const url = new URL(destination);
  return url.origin === origin ? url.pathname : undefined;
}

/** Returns rules that enter a cycle, including the cycle members. Each route is walked once. */
function loopRoutes(rules: ReadonlyMap<string, RedirectRule>, route: (path: string) => string, origin: string | undefined): ReadonlySet<string> {
  const resolved = new Map<string, boolean>();
  for (const start of rules.keys()) {
    const visited = new Set<string>();
    let next: string | undefined = start;
    while (next !== undefined && !visited.has(next) && !resolved.has(next)) {
      const rule = rules.get(next);
      if (rule === undefined) break;
      visited.add(next);
      const target = targetRoute(rule.destination, origin);
      next = target === undefined ? undefined : route(target);
    }
    const loop = next !== undefined && (visited.has(next) || resolved.get(next) === true);
    for (const path of visited) resolved.set(path, loop);
  }
  return new Set([...resolved].filter(([, loops]) => loops).map(([path]) => path));
}

function renderRule(rule: RedirectRule, format: RedirectFormat): string {
  return `${rule.source} ${rule.destination} ${rule.status}${format === "netlify" && rule.shadowsAssets ? "!" : ""}`;
}

function exceedsLimit(rule: RedirectRule, format: RedirectFormat, preceding: number): boolean {
  if (format === "cloudflare") return preceding >= 2000 || Buffer.byteLength(renderRule(rule, format)) > 1000;
  if (format === "vercel") return preceding >= 2048 || rule.source.length > 4096 || rule.destination.length > 4096;
  return false;
}

/** Reads and renders the compatible subset, without reading or writing files. */
export function previewRedirectFormats(input: RedirectFormatInput): RedirectFormatResult {
  const diagnostics: Diagnostic[] = [];
  const report: Report = (id, message, pos) => diagnostics.push({ id: `redirect-format.${id}`, message, pos, severity: "error" });
  const base = input.base ?? "";
  const origin = input.origin === undefined ? undefined : URL.parse(input.origin)?.origin;
  const validBase = base === "" || (literalPath(base) && !base.endsWith("/"));
  const validOrigin = input.origin === undefined || (origin === input.origin && /^https?:\/\//.test(origin));
  if (!validBase) report("invalid-base", "Expected an empty base or a literal path with no trailing slash.", linePos(input.file));
  if (!validOrigin) report("invalid-origin", "Expected a canonical HTTP(S) origin without a path, query or fragment.", linePos(input.file));
  const candidates = !validBase || !validOrigin ? [] : input.from === "vercel" ? jsonRules(input, report) : textRules(input, report);
  const route = input.from === "netlify" || input.to === "netlify" ? (path: string) => path.replace(/\/$/, "") || "/" : (path: string) => path;
  const byRoute = new Map<string, RedirectRule>();
  for (const [index, { source, destination, status, shadowsAssets, pos }] of candidates.entries()) {
    const target = typeof destination === "string" ? destinationAt(destination, base) : undefined;
    if (typeof source !== "string" || !literalPath(source) || typeof destination !== "string" || target === undefined ||
        !supportsStatus(input.from, status)) {
      report("unsupported-rule", "Expected literal paths, a relative or HTTPS destination, and a supported redirect status.", pos);
      continue;
    }
    const query = queryPolicy(input.from, target);
    if (exceedsLimit({ source, destination, status, shadowsAssets, query, pos }, input.from, index)) {
      report("rule-limit", `This rule exceeds a ${input.from} source file limit.`, pos);
      continue;
    }
    const oldPath = sitePath(source, base);
    const key = route(oldPath);
    if (byRoute.has(key)) {
      report("shadowed-rule", `A preceding rule claims ${JSON.stringify(oldPath)}; review first-match order.`, pos);
      continue;
    }
    byRoute.set(key, { source: oldPath, destination: target, status, shadowsAssets, query, pos });
  }
  const loops = loopRoutes(byRoute, route, origin);
  const rules: RedirectRule[] = [];
  for (const [key, rule] of byRoute) {
    if (loops.has(key)) {
      report("loop", `The rule for ${JSON.stringify(rule.source)} enters a redirect loop.`, rule.pos);
    } else if (!supportsStatus(input.to, rule.status) || (input.to !== "netlify" && !rule.shadowsAssets) ||
        queryPolicy(input.to, rule.destination) !== rule.query) {
      report("incompatible-rule", `The ${input.to} format cannot preserve this rule's status, asset precedence, or query behavior.`, rule.pos);
    } else if (exceedsLimit(rule, input.to, rules.length)) {
      report("rule-limit", `This rule exceeds a ${input.to} file limit.`, rule.pos);
    } else {
      rules.push(rule);
    }
  }
  const text = input.to === "vercel"
    ? `${JSON.stringify({ redirects: rules.map(({ source, destination, status }) => ({ source, destination,
        ...(status === 307 || status === 308 ? { permanent: status === 308 } : { statusCode: status }) })) }, null, 2)}\n`
    : rules.map((rule) => `${renderRule(rule, input.to)}\n`).join("");
  diagnostics.sort((a, b) => a.pos!.line - b.pos!.line || a.pos!.column - b.pos!.column);
  const path = input.to === "vercel" ? "vercel.json" : "_redirects";
  const accuracy = accuracyReport(
    [{ source: input.file, blocks: rules.map(({ pos }) => ({ line: pos.line, status: "full" })) }],
    [{ source: input.file, kind: "config", destination: path }],
    diagnostics,
  );
  return { format: 1, rules, output: { path, contents: text }, diagnostics, accuracy };
}
