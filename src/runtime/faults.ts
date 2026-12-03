/**
 * Seeded, test-only write interruptions (#1849).
 *
 * A fault plan is a deterministic sequence of write targets. The same seed and write count always produce the same
 * sequence, so a recovery test reproduces one crash exactly. Targets repeat in shuffled cycles, which means a plan
 * long enough to cover every target always interrupts each of checkpoint, lock, and audit at least once.
 */
export type FaultTarget = "checkpoint" | "lock" | "audit";

/** One deterministic schedule. */
export interface FaultPlan {
  readonly seed: number;
  /** One entry per attempted write: the target to interrupt, or `null` to let the write finish. */
  readonly faults: readonly (FaultTarget | null)[];
}

/** The targets a plan may interrupt, in stable order. */
export const FAULT_TARGETS: readonly FaultTarget[] = ["checkpoint", "lock", "audit"];

/** A small deterministic generator; it is not cryptography and never leaves this test surface. */
function seeded(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/** Plans `writes` attempted writes, each assigned a target from a shuffled cycle. */
export function planFaults(
  seed: number,
  writes: number,
  targets: readonly FaultTarget[] = FAULT_TARGETS,
): FaultPlan {
  if (!Number.isInteger(seed) || !Number.isInteger(writes) || writes < 0) {
    throw new RangeError("A fault plan needs a whole seed and a non-negative whole write count.");
  }
  if (targets.length === 0) throw new RangeError("A fault plan needs at least one target.");
  const random = seeded(seed);
  const faults: (FaultTarget | null)[] = [];
  let pool: FaultTarget[] = [];
  for (let index = 0; index < writes; index += 1) {
    if (pool.length === 0) {
      pool = [...targets];
      for (let last = pool.length - 1; last > 0; last -= 1) {
        const swap = Math.floor(random() * (last + 1));
        [pool[last], pool[swap]] = [pool[swap]!, pool[last]!];
      }
    }
    faults.push(pool.pop()!);
  }
  return { seed, faults };
}

/** The target to interrupt at write `index`, or `undefined` when the plan lets it finish. */
export function faultAt(plan: FaultPlan, index: number): FaultTarget | undefined {
  return plan.faults[index] ?? undefined;
}
