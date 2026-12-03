/**
 * Discovers the workflow packs a machine already has: the shipped packs and the manifests in local
 * folders. Nothing here contacts a registry or a network; a pack is either installed beside the
 * package or named by an explicit folder.
 *
 * A directory is read in name order, only `*.json` files that are not locks are considered, and the
 * final list is sorted by pack id, then version, then origin. Two machines with the same folders
 * therefore list the same packs in the same order.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { TaskProblem, WorkflowPackManifest } from "../contracts/task.ts";
import { WORKFLOW_PACKS } from "./workflow-builtin.ts";
import { parseWorkflowPackManifest } from "./workflow.ts";

/** Folder under a site root that holds project-local installed packs. */
export const WORKFLOW_PACK_DIR = ".mizzen/workflow-packs";

/** Where one discovered pack came from. */
export interface WorkflowPackLocation {
  /** `builtin` for a shipped pack, `local` for a manifest read from a folder. */
  readonly source: "builtin" | "local";
  /** `builtin`, or the folder the manifest was read from. */
  readonly origin: string;
  /** The validated manifest. */
  readonly manifest: WorkflowPackManifest;
}

/** What discovery found, and every local manifest it could not accept. */
export interface WorkflowDiscoveryResult {
  /** The valid packs, in stable order. */
  readonly packs: readonly WorkflowPackLocation[];
  /** A problem per unreadable or invalid local manifest; empty when every manifest is valid. */
  readonly problems: readonly TaskProblem[];
}

/** What discovery reads. */
export interface WorkflowDiscoveryOptions {
  /** The site root whose `WORKFLOW_PACK_DIR` is also read, when it exists. */
  readonly root?: string;
  /** Explicit local folders, read in the order given. */
  readonly dirs?: readonly string[];
  /** Include the shipped packs; defaults to true. */
  readonly builtins?: boolean;
}

/** Lists the shipped packs and the local manifests in the given and conventional folders. */
export async function discoverWorkflowPacks(
  options: WorkflowDiscoveryOptions = {},
): Promise<WorkflowDiscoveryResult> {
  const problems: TaskProblem[] = [];
  const local: WorkflowPackLocation[] = [];
  const dirs = [...(options.root === undefined ? [] : [join(options.root, WORKFLOW_PACK_DIR)]), ...(options.dirs ?? [])];

  for (const dir of dirs) {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if (isMissing(error)) continue;
      problems.push({
        path: "",
        code: "workflow.discovery",
        message: `Cannot read workflow pack folder \`${dir}\`: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    for (const name of names.sort(byCodePoint)) {
      if (!name.endsWith(".json") || name.endsWith(".lock.json")) continue;
      const file = join(dir, name);
      const read = await readManifest(file);
      if (read.manifest === undefined) {
        problems.push(...read.problems);
        continue;
      }
      local.push({ source: "local", origin: dir, manifest: read.manifest });
    }
  }

  const builtin =
    options.builtins === false
      ? []
      : WORKFLOW_PACKS.map((manifest): WorkflowPackLocation => ({ source: "builtin", origin: "builtin", manifest }));
  const packs = [...builtin, ...local].sort(
    (left, right) =>
      byCodePoint(left.manifest.id, right.manifest.id) ||
      byCodePoint(left.manifest.packVersion, right.manifest.packVersion) ||
      byCodePoint(left.origin, right.origin),
  );
  return { packs, problems };
}

/** Reads one manifest file, prefixing every problem with the file that caused it. */
async function readManifest(file: string): Promise<{ manifest?: WorkflowPackManifest; problems: readonly TaskProblem[] }> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    return {
      problems: [
        {
          path: "",
          code: "workflow.discovery",
          message: `Cannot read \`${file}\`: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return {
      problems: [{ path: "", code: "workflow.discovery", message: `\`${file}\` is not valid JSON.` }],
    };
  }
  const parsed = parseWorkflowPackManifest(value);
  return parsed.manifest === undefined
    ? { problems: parsed.problems.map((problem) => ({ ...problem, message: `${file}: ${problem.message}` })) }
    : { manifest: parsed.manifest, problems: [] };
}

/** True for a missing directory, the one read error discovery treats as "no packs here". */
function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "ENOENT";
}

/** Code-point ordering, so a sort never depends on the host locale. */
function byCodePoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
