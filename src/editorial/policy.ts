/**
 * Editorial ownership policy: who owns a page, which reviewers it needs, how many approvals, and which roles may
 * approve, chosen by the page's source path.
 *
 * The policy is read from `_data/editorial-policy.yml` (`site.data["editorial-policy"]`, also readable as
 * `site.data.editorialPolicy`). The shape is a default scope plus an ordered list of path rules:
 *
 * ```yaml
 * html: true
 * default:
 *   owner: docs
 *   reviewers: [grace]
 *   required: 1
 *   roles: [reviewer]
 * rules:
 *   - path: guide/security
 *     owner: security
 *     reviewers: [linus]
 *     required: 2
 *     roles: [security-reviewer]
 * ```
 *
 * A rule may set only one field and inherits the rest from the default. A rule's `path` is a page source path relative
 * to the site root, using `/`; it matches the exact file and every file below it at a segment boundary, and a trailing
 * `/**` is accepted as the same folder prefix. **Most specific wins**: the longest matching path, and a later rule at
 * the same path overrides an earlier one. A page no rule matches uses the default. The page's own lock record may name
 * an owner and extra reviewers; they extend the resolved scope and never replace its required count or roles, so a page
 * cannot lower its own bar.
 *
 * The built-in default requires one approval and no named reviewer. Invalid input is reported, never silently turned
 * into a policy: an invalid default field falls back for that field only, and an invalid rule is ignored whole.
 */
import type {
  EditorialEntry,
  EditorialPolicyDiagnostic,
  EditorialPolicyResolution,
  EditorialPolicyRule,
  EditorialReviewPolicy,
  MatchedEditorialPolicy,
} from "../contracts/index.ts";

/** The policy when nothing valid is configured: one approval, any authorized identity, no queue HTML. */
export const DEFAULT_EDITORIAL_POLICY: EditorialReviewPolicy = { reviewers: [], required: 1, roles: [], html: false };

/** The step the query type `unknown` becomes a string array, or `undefined` when it is not a list of names. */
function namesOf(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "" || entry.trim() !== entry) return undefined;
    names.push(entry);
  }
  return new Set(names).size === names.length ? names : undefined;
}

/** A positive whole number, also accepted as a numeric string, as the data channel does elsewhere. */
function countOf(value: unknown): number | undefined {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof number === "number" && Number.isInteger(number) && number >= 1 ? number : undefined;
}

/** A rule path without its leading or trailing slash and without `/**`, or `undefined` when it cannot name a scope. */
function pathOf(value: unknown): string | undefined {
  if (typeof value !== "string" || value.startsWith("/")) return undefined;
  const path = value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "").replace(/\/\*\*$/, "");
  if (path === "" || path.includes("\0")) return undefined;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..") ? path : undefined;
}

/** Normalizes a page source path the same way a rule path is normalized. */
function sourcePathOf(value: string): string | undefined {
  const path = value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
  if (path === "" || path.includes("\0")) return undefined;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..") ? path : undefined;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** The policy fields one mapping sets, ignoring the ones it does not. Invalid fields are reported and left out. */
function fieldsOf(
  value: Record<string, unknown>,
  where: string,
  diagnostics: EditorialPolicyDiagnostic[],
  rule?: number,
): Omit<EditorialPolicyRule, "path"> {
  const fields: { owner?: string; reviewers?: readonly string[]; required?: number; roles?: readonly string[] } = {};
  if (value.owner !== undefined) {
    if (typeof value.owner === "string" && value.owner.trim() !== "") fields.owner = value.owner;
    else diagnostics.push({ code: where, message: `The editorial policy ${rule === undefined ? "default" : `rule ${rule}`} has an invalid \`owner\`.`, ...(rule === undefined ? {} : { rule }) });
  }
  for (const field of ["reviewers", "roles"] as const) {
    if (value[field] === undefined) continue;
    const names = namesOf(value[field]);
    if (names === undefined) {
      diagnostics.push({ code: where, message: `The editorial policy ${rule === undefined ? "default" : `rule ${rule}`} has an invalid \`${field}\` list.`, ...(rule === undefined ? {} : { rule }) });
      continue;
    }
    fields[field] = names;
  }
  if (value.required !== undefined) {
    const required = countOf(value.required);
    if (required === undefined) {
      diagnostics.push({ code: where, message: `The editorial policy ${rule === undefined ? "default" : `rule ${rule}`} has an invalid \`required\` count.`, ...(rule === undefined ? {} : { rule }) });
    } else {
      fields.required = required;
    }
  }
  return fields;
}

/** Resolves the config value into a default scope and its valid rules. The resolver reads no clock or filesystem. */
export function resolveEditorialPolicy(value: unknown): EditorialPolicyResolution {
  const diagnostics: EditorialPolicyDiagnostic[] = [];
  const policy: { owner?: string; reviewers: readonly string[]; required: number; roles: readonly string[]; html: boolean } = {
    ...DEFAULT_EDITORIAL_POLICY,
  };
  if (value === undefined) return { default: policy, rules: [], diagnostics };
  const record = recordOf(value);
  if (record === undefined) {
    diagnostics.push({ code: "editorial-policy.invalid", message: "The editorial policy is not a mapping." });
    return { default: policy, rules: [], diagnostics };
  }
  if (record.html !== undefined) {
    if (typeof record.html === "boolean") policy.html = record.html;
    else diagnostics.push({ code: "editorial-policy.invalid-default", message: "The editorial policy's `html` must be true or false." });
  }
  const defaults = record.default === undefined ? record : recordOf(record.default);
  if (record.default !== undefined && defaults === undefined) {
    diagnostics.push({ code: "editorial-policy.invalid-default", message: "The editorial policy's `default` is not a mapping." });
  } else if (defaults !== undefined) {
    Object.assign(policy, fieldsOf(defaults, "editorial-policy.invalid-default", diagnostics));
  }

  const rules: EditorialPolicyRule[] = [];
  if (record.rules !== undefined) {
    if (!Array.isArray(record.rules)) {
      diagnostics.push({ code: "editorial-policy.invalid-rules", message: "The editorial policy's `rules` is not a list." });
    } else {
      record.rules.forEach((raw, index) => {
        const number = index + 1;
        const rule = recordOf(raw);
        if (rule === undefined) {
          diagnostics.push({ code: "editorial-policy.invalid-rule", message: `Editorial policy rule ${number} is not a mapping.`, rule: number });
          return;
        }
        const path = pathOf(rule.path);
        if (path === undefined) {
          diagnostics.push({ code: "editorial-policy.invalid-rule", message: `Editorial policy rule ${number} has an invalid \`path\`.`, rule: number });
          return;
        }
        const before = diagnostics.length;
        const fields = fieldsOf(rule, "editorial-policy.invalid-rule", diagnostics, number);
        if (diagnostics.length > before) return;
        rules.push({ path, ...fields });
      });
    }
  }
  return { default: policy, rules, diagnostics };
}

/** True when `rulePath` names `source` itself or a folder containing it, at a path-segment boundary. */
function matchesPath(rulePath: string, source: string): boolean {
  return source === rulePath || source.startsWith(`${rulePath}/`);
}

/** The policy for a page: the longest matching rule, later rule first when paths tie, or the default. */
export function policyFor(resolution: EditorialPolicyResolution, sourceFile: string): MatchedEditorialPolicy {
  const source = sourcePathOf(sourceFile);
  const merged = (rule: EditorialPolicyRule | undefined): MatchedEditorialPolicy => {
    const owner = rule?.owner ?? resolution.default.owner;
    return {
      ...(owner === undefined ? {} : { owner }),
      reviewers: rule?.reviewers ?? resolution.default.reviewers,
      required: rule?.required ?? resolution.default.required,
      roles: rule?.roles ?? resolution.default.roles,
      html: resolution.default.html,
      path: rule?.path ?? null,
    };
  };
  if (source === undefined) return merged(undefined);
  let matched: EditorialPolicyRule | undefined;
  for (const rule of resolution.rules) {
    if (!matchesPath(rule.path, source)) continue;
    if (matched === undefined || rule.path.length >= matched.path.length) matched = rule;
  }
  return merged(matched);
}

/** One page's resolved scope: the policy plus the page's own owner and extra reviewers. */
export interface EditorialScope extends MatchedEditorialPolicy {
  /** The owner the page or its policy names. */
  readonly owner?: string;
  /** The policy's reviewers plus the page's own, in that order. */
  readonly reviewers: readonly string[];
}

/**
 * Resolves the scope for one page. The page's lock record may add reviewers and name its owner; it cannot reduce the
 * required count or the roles, so the same page never lowers its own bar.
 */
export function editorialScopeFor(
  resolution: EditorialPolicyResolution,
  sourceFile: string,
  entry?: Pick<EditorialEntry, "owner" | "reviewers">,
): EditorialScope {
  const policy = policyFor(resolution, sourceFile);
  const reviewers = [...new Set([...policy.reviewers, ...(entry?.reviewers ?? [])])];
  const owner = entry?.owner ?? policy.owner;
  return { ...policy, ...(owner === undefined ? {} : { owner }), reviewers };
}

/** The editorial policy value from `_data`: the dashed key wins over the camelCase alias. */
export function editorialPolicyValue(data: Readonly<Record<string, unknown>>): unknown {
  return data["editorial-policy"] ?? data.editorialPolicy;
}
