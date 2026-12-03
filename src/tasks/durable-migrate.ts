/**
 * Explicit migration from older durable state documents to version 1.
 *
 * Version 1 is read as-is. Version 0 used `currentStep`, step records without an idempotency key,
 * and a checkpoint without its checksum; it also omitted the lease, cancellation, and effect
 * fields. The migration fills those from the content, so the result is a normal sealed state.
 * A failed conversion returns no state and leaves the original file byte-identical.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { DurableReceipt, DurableStateParseResult, DurableTaskState } from "../contracts/durable.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import {
  durableReceiptDigest,
  durableStepKey,
  parseDurableTaskState,
  sealDurableState,
} from "./durable.ts";
import { writeDurableFile } from "./durable-store.ts";

/** The current durable state version. */
export const DURABLE_DOCUMENT_VERSION = 1;

/** The result of migrating a decoded durable state. */
export interface DurableMigrateResult extends DurableStateParseResult {
  /** True when an older version was converted; false when version 1 was read as-is. */
  readonly migrated: boolean;
}

/** What {@link migrateDurableFile} needs. */
export interface DurableMigrateFileOptions {
  /** Where to write the migrated state. Default: the source path, replaced atomically. */
  readonly target?: string;
  /** Where to keep the pre-migration bytes. Default: `<source>.bak`. `false` writes no backup. */
  readonly backup?: string | false;
}

/** The result of migrating a file. */
export interface DurableMigrateFileResult extends DurableMigrateResult {
  /** The file that now holds the migrated state, when the write succeeded. */
  readonly written?: string;
  /** The backup that holds the pre-migration bytes, when one was needed or already existed. */
  readonly backup?: string;
}

/** The default backup path beside a durable state file. */
export function durableBackupPath(source: string): string {
  return `${source}.bak`;
}

/** Migrates a decoded durable state. Supported versions: 0, migrated; 1, read as-is. */
export function migrateDurableState(value: unknown): DurableMigrateResult {
  if (!isObject(value)) {
    return {
      migrated: false,
      problems: [{ path: "", code: "durable.malformed", message: "A durable state must be a JSON object." }],
    };
  }
  const version = value.version;
  if (version === DURABLE_DOCUMENT_VERSION) {
    return { migrated: false, ...parseDurableTaskState(value) };
  }
  if (version === 0) return migrateV0(value);

  return {
    migrated: false,
    problems: [
      {
        path: "/version",
        code: "durable.version",
        message: `Only durable state versions 0 and 1 can be read; found ${JSON.stringify(version)}.`,
      },
    ],
  };
}

/** Converts one version-0 document: renamed step field, added keys, sealed checkpoint and receipt. */
function migrateV0(raw: Record<string, unknown>): DurableMigrateResult {
  const taskId = typeof raw.taskId === "string" ? raw.taskId : "";
  const snapshot = typeof raw.snapshot === "string" ? raw.snapshot : "";
  const steps = Array.isArray(raw.steps) ? raw.steps.map((step, index) => migrateStep(step, index, taskId)) : raw.steps;
  const checkpoint = migrateCheckpoint(raw.checkpoint);
  const receipt = migrateReceipt(raw.receipt, taskId, snapshot);

  const candidate: Omit<DurableTaskState, "checksum"> = {
    version: 1,
    taskId,
    goal: typeof raw.goal === "string" ? raw.goal : "",
    step: typeof raw.currentStep === "number" ? raw.currentStep : -1,
    snapshot,
    policy: typeof raw.policy === "string" ? raw.policy : "",
    status: raw.status as DurableTaskState["status"],
    steps: steps as DurableTaskState["steps"],
    checkpoint: checkpoint as DurableTaskState["checkpoint"],
    receipt: receipt as DurableTaskState["receipt"],
    lease: (raw.lease ?? null) as DurableTaskState["lease"],
    cancelRequested: typeof raw.cancelRequested === "boolean" ? raw.cancelRequested : false,
    cancelReason: typeof raw.cancelReason === "string" ? raw.cancelReason : null,
    effects: (raw.effects ?? []) as DurableTaskState["effects"],
  };
  const parsed = parseDurableTaskState(sealDurableState(candidate));
  return { migrated: true, ...parsed };
}

/** Adds the stable step key a version-0 record did not have. */
function migrateStep(step: unknown, position: number, taskId: string): unknown {
  if (!isObject(step)) return step;
  const index = typeof step.index === "number" ? step.index : position;
  if (typeof step.id !== "string" || taskId === "") return { ...step, index };
  return { ...step, index, idempotencyKey: durableStepKey(taskId, index, step.id) };
}

/** Recomputes the checkpoint checksum a version-0 record omitted. */
function migrateCheckpoint(value: unknown): unknown {
  if (!isObject(value)) return value;
  if (
    typeof value.step !== "number" ||
    typeof value.id !== "string" ||
    typeof value.output !== "string"
  ) {
    return value;
  }
  const basis = { step: value.step, id: value.id, output: value.output };
  return { ...basis, checksum: sha256(canonicalJson(basis)) };
}

/** Rebuilds a version-0 receipt from its steps and deterministic digest. */
function migrateReceipt(value: unknown, taskId: string, snapshot: string): DurableReceipt | null | unknown {
  if (value === null || value === undefined) return null;
  if (!isObject(value) || !Array.isArray(value.steps)) return value;
  const steps = value.steps.map((step) => {
    if (!isObject(step)) return step;
    return { id: step.id, output: step.output };
  }) as DurableReceipt["steps"];
  return {
    taskId,
    snapshot,
    steps,
    digest: durableReceiptDigest(taskId, snapshot, steps),
  };
}

/** Reads, migrates, and atomically writes one durable state file. */
export async function migrateDurableFile(
  source: string,
  options: DurableMigrateFileOptions = {},
): Promise<DurableMigrateFileResult> {
  let text: string;
  try {
    text = await readFile(source, "utf8");
  } catch (error) {
    return {
      migrated: false,
      problems: [
        {
          path: "",
          code: "durable.read",
          message: `Cannot read \`${source}\`: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return {
      migrated: false,
      problems: [
        {
          path: "",
          code: "durable.json",
          message: `\`${source}\` is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }

  const migrated = migrateDurableState(value);
  if (migrated.state === undefined) return migrated;

  const target = options.target ?? source;
  const backup = options.backup === false ? undefined : options.backup ?? durableBackupPath(source);
  // The backup is the original bytes and is written before the target. A second attempt finds it and keeps it, so a
  // retry never replaces the only recoverable copy with an already-migrated one.
  if (backup !== undefined && migrated.migrated) {
    if (!existsSync(backup)) await writeDurableFile(backup, text);
  }
  await writeDurableFile(target, `${JSON.stringify(migrated.state, null, 2)}\n`);
  return { ...migrated, written: target, ...(backup === undefined ? {} : { backup }) };
}

/** True for a plain JSON object. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
