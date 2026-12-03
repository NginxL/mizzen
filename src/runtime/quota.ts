/**
 * Quotas per authorized identity and project (#1846).
 *
 * A quota is charged against one scope: an identity inside one project. The most specific policy wins — the same
 * identity and project, then the identity alone, then the defaults — so work in one project cannot spend another
 * project's budget. A charge that would take any limit over its value is refused and leaves the scope's usage
 * untouched, which keeps over-quota work confined to the scope that asked for it.
 */
import type { AccessPolicyProblem } from "../contracts/permissions.ts";

/** The four independent limits. Each is spent and enforced on its own. */
export interface QuotaLimits {
  readonly cpuMs: number;
  readonly memoryMb: number;
  readonly storageMb: number;
  readonly requests: number;
}

/** The usage one scope has been charged so far. */
export interface QuotaUsage {
  cpuMs: number;
  memoryMb: number;
  storageMb: number;
  requests: number;
}

/** One quota policy. `project` absent applies to every project of the identity. */
export interface QuotaPolicy {
  readonly identity: string;
  readonly project?: string;
  readonly limits: QuotaLimits;
}

/** The identity and project a charge belongs to. */
export interface QuotaScope {
  readonly identity: string;
  readonly project: string;
}

/** What one call wants to spend. Absent values spend nothing. */
export type QuotaCharge = Partial<QuotaLimits>;

/** The result of one charge. */
export interface QuotaDecision {
  /** True when the charge fit and was recorded. */
  readonly allowed: boolean;
  /** The scope that was charged. */
  readonly scope: QuotaScope;
  /** The scope's usage after an allowed charge, or its unchanged usage after a refusal. */
  readonly usage: QuotaUsage;
  /** Every limit the charge would exceed; empty when allowed. */
  readonly problems: readonly AccessPolicyProblem[];
}

/** A ledger that charges and reports one usage per scope. */
export interface QuotaLedger {
  /** Records `charge` when every limit still has room; otherwise refuses it without changing usage. */
  charge(scope: QuotaScope, charge: QuotaCharge): QuotaDecision;
  /** The usage recorded for a scope; zero before its first allowed charge. */
  usageOf(scope: QuotaScope): QuotaUsage;
}

/** The limits an identity with no policy and no defaults receives. */
export const DEFAULT_QUOTA_LIMITS: QuotaLimits = { cpuMs: 60_000, memoryMb: 512, storageMb: 1_024, requests: 1_000 };

const ZERO: QuotaUsage = { cpuMs: 0, memoryMb: 0, storageMb: 0, requests: 0 };
const KEYS = ["cpuMs", "memoryMb", "storageMb", "requests"] as const;

/** Creates a ledger. A policy or defaults with a negative or non-finite limit is refused. */
export function createQuotaLedger(options: {
  readonly policies: readonly QuotaPolicy[];
  readonly defaults?: QuotaLimits;
}): QuotaLedger {
  const defaults = options.defaults ?? DEFAULT_QUOTA_LIMITS;
  for (const limits of [defaults, ...options.policies.map((policy) => policy.limits)]) validate(limits);

  const usage = new Map<string, QuotaUsage>();
  const keyOf = (scope: QuotaScope): string => `${scope.identity}\0${scope.project}`;

  const policyFor = (scope: QuotaScope): QuotaLimits => {
    const exact = options.policies.find((policy) => policy.identity === scope.identity && policy.project === scope.project);
    if (exact !== undefined) return exact.limits;
    const identity = options.policies.find((policy) => policy.identity === scope.identity && policy.project === undefined);
    return identity?.limits ?? defaults;
  };

  return {
    charge(scope, charge) {
      if (scope.identity.trim() === "" || scope.project.trim() === "") {
        return {
          allowed: false,
          scope,
          usage: ZERO,
          problems: [{ path: "", code: "quota.scope", message: "A quota charge needs a non-empty identity and project." }],
        };
      }
      const limits = policyFor(scope);
      const current = usage.get(keyOf(scope)) ?? ZERO;
      const next: QuotaUsage = { ...current };
      const problems: AccessPolicyProblem[] = [];
      for (const key of KEYS) {
        const amount = charge[key] ?? 0;
        if (!Number.isFinite(amount) || amount < 0) {
          problems.push({
            path: `/${key}`,
            code: "quota.invalid",
            message: `A \`${key}\` charge must be a non-negative finite number.`,
          });
          continue;
        }
        const spent = current[key] + amount;
        next[key] = spent;
        if (spent > limits[key]) {
          problems.push({
            path: `/${key}`,
            code: "quota.exceeded",
            message: `${scope.identity} in ${scope.project} would spend ${spent} ${key}; its limit is ${limits[key]}.`,
          });
        }
      }
      if (problems.length > 0) return { allowed: false, scope, usage: current, problems };
      usage.set(keyOf(scope), next);
      return { allowed: true, scope, usage: next, problems: [] };
    },
    usageOf(scope) {
      return usage.get(keyOf(scope)) ?? ZERO;
    },
  };
}

/** Refuses a limit that is not a non-negative finite number. */
function validate(limits: QuotaLimits): void {
  for (const key of KEYS) {
    if (!Number.isFinite(limits[key]) || limits[key] < 0) {
      throw new RangeError(`A quota limit for \`${key}\` must be a non-negative finite number.`);
    }
  }
}
