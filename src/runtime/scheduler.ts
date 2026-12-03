/**
 * A fair, bounded scheduler for concurrent gateway work (#1845).
 *
 * At most `workers` jobs run at once. Jobs are queued by class: short read work and larger tasks. When both classes
 * wait, the scheduler alternates between them, so a long stream of tasks cannot keep every read waiting forever and a
 * stream of reads cannot starve a task. Within one class the order is the order it was submitted.
 */
export type WorkKind = "read" | "task";

/** A scheduler that runs one job per free worker and never more. */
export interface FairScheduler {
  /** Queues `work` and settles with its result or its error. */
  run<T>(kind: WorkKind, work: () => Promise<T> | T): Promise<T>;
  /** Jobs currently running. */
  readonly active: number;
  /** Jobs waiting for a worker. */
  readonly pending: number;
}

interface Waiting {
  readonly kind: WorkKind;
  readonly work: () => unknown;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
}

/** Creates a scheduler with a positive whole number of workers. */
export function createFairScheduler(options: { readonly workers: number }): FairScheduler {
  if (!Number.isInteger(options.workers) || options.workers < 1) {
    throw new RangeError("A scheduler needs a positive whole number of workers.");
  }
  const workers = options.workers;
  const waiting: Record<WorkKind, Waiting[]> = { read: [], task: [] };
  let active = 0;
  let last: WorkKind | undefined;

  const next = (): Waiting | undefined => {
    const read = waiting.read[0];
    const task = waiting.task[0];
    if (read === undefined && task === undefined) return undefined;
    if (read === undefined) return waiting.task.shift();
    if (task === undefined) return waiting.read.shift();
    return waiting[last === "task" ? "read" : "task"].shift();
  };

  const pump = (): void => {
    while (active < workers) {
      const job = next();
      if (job === undefined) return;
      active += 1;
      last = job.kind;
      Promise.resolve()
        .then(job.work)
        .then(
          (value) => {
            active -= 1;
            job.resolve(value);
            pump();
          },
          (reason) => {
            active -= 1;
            job.reject(reason);
            pump();
          },
        );
    }
  };

  return {
    run<T>(kind: WorkKind, work: () => Promise<T> | T): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting[kind].push({ kind, work, resolve: resolve as (value: unknown) => void, reject });
        pump();
      });
    },
    get active() {
      return active;
    },
    get pending() {
      return waiting.read.length + waiting.task.length;
    },
  };
}
