/**
 * The reviewed half of pack integrity: a lock pins the manifest digest and every origin digest, so
 * a changed input or a changed source fails verification until a person reviews the change and
 * rebuilds the lock.
 *
 * Neither function reads a file, a clock, or the network. {@link buildWorkflowPackLock} derives the
 * lock from one manifest; {@link verifyWorkflowPackLock} compares a manifest with the lock it is
 * run under and names the exact field that moved.
 */
import type {
  TaskProblem,
  WorkflowPackLock,
  WorkflowPackLockParseResult,
  WorkflowPackManifest,
} from "../contracts/task.ts";
import { workflowPackDigest } from "./workflow.ts";

/** The only workflow pack lock version this parser accepts. */
export const WORKFLOW_PACK_LOCK_VERSION = 1;

/** Derives the lock a reviewed manifest should carry. */
export function buildWorkflowPackLock(manifest: WorkflowPackManifest): WorkflowPackLock {
  return {
    version: 1,
    pack: {
      id: manifest.id,
      version: manifest.packVersion,
      digest: workflowPackDigest(manifest),
    },
    origins: [...(manifest.sources ?? [])]
      .sort((left, right) => byCodePoint(left.ref, right.ref))
      .map((source) => ({ ref: source.ref, digest: source.digest })),
  };
}

/** Parses an already-decoded JSON value such as `JSON.parse(text)` into a lock. */
export function parseWorkflowPackLock(value: unknown): WorkflowPackLockParseResult {
  const problems: TaskProblem[] = [];
  const record = objectOf(value);
  if (record === undefined) {
    return {
      problems: [{ path: "", code: "workflow.lock-shape", message: "A workflow pack lock must be a JSON object." }],
    };
  }
  if (record.version !== 1) {
    problems.push({
      path: "/version",
      code: "workflow.lock-version",
      message: "Only workflow pack lock version 1 is supported.",
    });
  }
  const pack = objectOf(record.pack);
  if (pack === undefined) {
    problems.push({ path: "/pack", code: "workflow.lock-shape", message: "The lock needs a `pack` object." });
  } else {
    problems.push(...textProblem(pack.id, "/pack/id", "The lock's pack id"));
    problems.push(...textProblem(pack.version, "/pack/version", "The lock's pack version"));
    problems.push(...digestProblem(pack.digest, "/pack/digest", "The lock's manifest digest"));
  }
  const origins = record.origins;
  if (!Array.isArray(origins)) {
    problems.push({
      path: "/origins",
      code: "workflow.lock-shape",
      message: "The lock's `origins` must be an array, empty when the pack declares no sources.",
    });
  } else {
    const seen = new Set<string>();
    origins.forEach((origin, index) => {
      const entry = objectOf(origin);
      if (entry === undefined) {
        problems.push({
          path: `/origins/${index}`,
          code: "workflow.lock-shape",
          message: `Origin ${index} must be an object with \`ref\` and \`digest\`.`,
        });
        return;
      }
      problems.push(...textProblem(entry.ref, `/origins/${index}/ref`, "An origin reference"));
      problems.push(...digestProblem(entry.digest, `/origins/${index}/digest`, "An origin digest"));
      if (typeof entry.ref === "string" && seen.has(entry.ref)) {
        problems.push({
          path: `/origins/${index}/ref`,
          code: "workflow.lock-duplicate",
          message: `Origin \`${entry.ref}\` is pinned more than once in the lock.`,
        });
      }
      if (typeof entry.ref === "string") seen.add(entry.ref);
    });
  }

  return problems.length === 0
    ? { lock: value as WorkflowPackLock, problems }
    : { problems };
}

/** Compares a manifest with the lock it must run under. */
export function verifyWorkflowPackLock(
  manifest: WorkflowPackManifest,
  lock: WorkflowPackLock,
): readonly TaskProblem[] {
  const problems: TaskProblem[] = [];
  if (lock.pack.id !== manifest.id) {
    problems.push({
      path: "/pack/id",
      code: "workflow.lock-identity",
      message: `The lock pins pack \`${lock.pack.id}\`, but the manifest is \`${manifest.id}\`; use the lock that reviewed this pack.`,
    });
  }
  if (lock.pack.version !== manifest.packVersion) {
    problems.push({
      path: "/pack/version",
      code: "workflow.lock-identity",
      message: `The lock pins version \`${lock.pack.version}\`, but the manifest is \`${manifest.packVersion}\`; use the lock that reviewed this pack.`,
    });
  }
  const digest = workflowPackDigest(manifest);
  if (lock.pack.digest !== digest) {
    problems.push({
      path: "/pack/digest",
      code: "workflow.lock-digest",
      message: `The manifest digest is \`${digest}\`, but the lock pins \`${lock.pack.digest}\`; a changed input, step, or output needs review and a rebuilt lock.`,
    });
  }

  const manifestOrigins = new Map((manifest.sources ?? []).map((source) => [source.ref, source.digest]));
  const locked = new Map(lock.origins.map((origin) => [origin.ref, origin.digest]));
  for (const [ref, originDigest] of manifestOrigins) {
    if (!locked.has(ref)) {
      problems.push({
        path: "/origins",
        code: "workflow.lock-origin-missing",
        message: `The manifest pins origin \`${ref}\`, but the lock does not; rebuild the lock to review it.`,
      });
    } else if (locked.get(ref) !== originDigest) {
      problems.push({
        path: `/origins/${lock.origins.findIndex((origin) => origin.ref === ref)}/digest`,
        code: "workflow.lock-origin",
        message: `Origin \`${ref}\` is \`${originDigest}\` in the manifest, but the lock pins \`${locked.get(ref)}\`; review the changed source and rebuild the lock.`,
      });
    }
  }
  lock.origins.forEach((origin, index) => {
    if (!manifestOrigins.has(origin.ref)) {
      problems.push({
        path: `/origins/${index}/ref`,
        code: "workflow.lock-origin-extra",
        message: `The lock pins origin \`${origin.ref}\`, which the manifest no longer declares; rebuild the lock.`,
      });
    }
  });
  return problems;
}

/** A record, or `undefined` for anything else including arrays and null. */
function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A non-empty string problem, if the value is not one. */
function textProblem(value: unknown, path: string, what: string): readonly TaskProblem[] {
  return typeof value === "string" && value.trim() !== ""
    ? []
    : [{ path, code: "workflow.lock-shape", message: `${what} must be a non-empty string.` }];
}

/** A SHA-256 digest problem, if the value is not one. */
function digestProblem(value: unknown, path: string, what: string): readonly TaskProblem[] {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
    ? []
    : [{ path, code: "workflow.lock-digest", message: `${what} must be a 64-character lowercase SHA-256 digest.` }];
}

/** Code-point ordering, so a sort never depends on the host locale. */
function byCodePoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
