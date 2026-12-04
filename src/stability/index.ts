/**
 * The Public Stability and Migration contract (#1619, #1624, #1627). One versioned snapshot names the CLI, schema,
 * and SDK surface of a release. The check answers one question: does a candidate break a promise the baseline never
 * announced?
 *
 * The reader is deterministic and offline. It writes nothing, sorts every report, and points each problem at the
 * snapshot position that justifies it. An invalid document returns no snapshot, and a refused candidate returns no
 * passing report.
 */
import type {
  StabilityChange,
  StabilityEntry,
  StabilityMigrationResult,
  StabilityParseResult,
  StabilityProblem,
  StabilityReport,
  StabilitySnapshot,
} from "../contracts/stability.ts";
import { STABILITY_CONTRACT_VERSION } from "../contracts/version.ts";

/** The surfaces version 1 knows. */
const SURFACES = new Set(["cli", "schema", "sdk"]);

/** A release version, compared as three numbers. */
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

/** A problem at one JSON Pointer. */
function problem(path: string, code: string, message: string): StabilityProblem {
  return { path, code, message };
}

/** True for a plain JSON object. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The identity the contract compares entries by. */
function keyOf(entry: StabilityEntry): string {
  return `${entry.surface}:${entry.id}`;
}

/** Compares strings by code point so every platform sorts alike. */
function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A valid release version. */
function isVersion(value: unknown): value is string {
  return typeof value === "string" && VERSION.test(value);
}

/**
 * Validates and reads a version-1 snapshot. A missing field, an unknown surface or state, a duplicate identity, or
 * another version returns problems and no snapshot.
 */
export function parseStabilitySnapshot(value: unknown): StabilityParseResult {
  if (!isObject(value)) {
    return { problems: [problem("", "stability.invalid-snapshot", "A stability snapshot must be a JSON object.")] };
  }
  if (value.version !== STABILITY_CONTRACT_VERSION) {
    return {
      problems: [
        problem(
          "/version",
          "stability.version",
          `Only stability snapshot version ${STABILITY_CONTRACT_VERSION} is supported; migrate an older snapshot first.`,
        ),
      ],
    };
  }
  if (!isVersion(value.package)) {
    return { problems: [problem("/package", "stability.invalid-snapshot", "`package` must be a release version like `0.2.8`.")] };
  }
  if (!Array.isArray(value.entries)) {
    return { problems: [problem("/entries", "stability.invalid-snapshot", "`entries` must be an array.")] };
  }
  const entries: StabilityEntry[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of value.entries.entries()) {
    const path = `/entries/${index}`;
    if (!isObject(raw)) {
      return { problems: [problem(path, "stability.invalid-snapshot", "Every entry must be a JSON object.")] };
    }
    const { surface, id, state, replacement, removeIn } = raw;
    if (typeof surface !== "string" || !SURFACES.has(surface)) {
      return { problems: [problem(`${path}/surface`, "stability.surface", "`surface` must be `cli`, `schema`, or `sdk`.")] };
    }
    if (typeof id !== "string" || id.length === 0) {
      return { problems: [problem(`${path}/id`, "stability.invalid-snapshot", "`id` must be a non-empty string.")] };
    }
    if (state !== "active" && state !== "deprecated") {
      return { problems: [problem(`${path}/state`, "stability.state", "`state` must be `active` or `deprecated`.")] };
    }
    if (replacement !== undefined && (typeof replacement !== "string" || replacement.length === 0)) {
      return { problems: [problem(`${path}/replacement`, "stability.invalid-snapshot", "`replacement` must be a non-empty string when present.")] };
    }
    if (removeIn !== undefined && !isVersion(removeIn)) {
      return { problems: [problem(`${path}/removeIn`, "stability.invalid-snapshot", "`removeIn` must be a release version when present.")] };
    }
    const key = `${surface}:${id}`;
    if (seen.has(key)) {
      return { problems: [problem(path, "stability.duplicate-entry", `\`${key}\` appears more than once; keep one entry.`)] };
    }
    seen.add(key);
    entries.push({
      surface: surface as StabilityEntry["surface"],
      id,
      state,
      ...(replacement === undefined ? {} : { replacement }),
      ...(removeIn === undefined ? {} : { removeIn }),
    });
  }
  return {
    snapshot: { version: STABILITY_CONTRACT_VERSION, package: value.package, entries },
    problems: [],
  };
}

/**
 * Migrates a version-0 snapshot to version 1. Version 1 passes through the parser unchanged, so migrating on every
 * run is safe. The input order, package version, and every `surface:id` stay; every migrated entry starts `active`.
 */
export function migrateStabilitySnapshot(value: unknown): StabilityMigrationResult {
  if (isObject(value) && value.version === STABILITY_CONTRACT_VERSION) {
    const parsed = parseStabilitySnapshot(value);
    return {
      version: STABILITY_CONTRACT_VERSION,
      ...(parsed.snapshot === undefined ? {} : { snapshot: parsed.snapshot }),
      problems: parsed.problems,
    };
  }
  if (!isObject(value)) {
    return {
      version: STABILITY_CONTRACT_VERSION,
      problems: [problem("", "stability.invalid-snapshot", "A stability snapshot must be a JSON object.")],
    };
  }
  if (value.version !== 0) {
    return {
      version: STABILITY_CONTRACT_VERSION,
      problems: [problem("/version", "stability.version", "Only stability snapshot versions 0 and 1 can be migrated.")],
    };
  }
  if (!isVersion(value.package)) {
    return {
      version: STABILITY_CONTRACT_VERSION,
      problems: [problem("/package", "stability.invalid-snapshot", "`package` must be a release version like `0.2.8`.")],
    };
  }
  if (!Array.isArray(value.surface)) {
    return {
      version: STABILITY_CONTRACT_VERSION,
      problems: [problem("/surface", "stability.invalid-migration", "A version-0 snapshot needs `surface`, an array of `surface:id` strings.")],
    };
  }
  const entries: StabilityEntry[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of value.surface.entries()) {
    const path = `/surface/${index}`;
    if (typeof raw !== "string") {
      return {
        version: STABILITY_CONTRACT_VERSION,
        problems: [problem(path, "stability.invalid-migration", "Every version-0 surface item must be a `surface:id` string.")],
      };
    }
    const colon = raw.indexOf(":");
    const surface = colon < 0 ? "" : raw.slice(0, colon);
    const id = colon < 0 ? "" : raw.slice(colon + 1);
    if (!SURFACES.has(surface) || id.length === 0) {
      return {
        version: STABILITY_CONTRACT_VERSION,
        problems: [problem(path, "stability.invalid-migration", `\`${raw}\` is not a known surface and a non-empty id separated by a colon.`)],
      };
    }
    const key = `${surface}:${id}`;
    if (seen.has(key)) {
      return {
        version: STABILITY_CONTRACT_VERSION,
        problems: [problem(path, "stability.duplicate-entry", `\`${key}\` appears more than once; keep one entry.`)],
      };
    }
    seen.add(key);
    entries.push({ surface: surface as StabilityEntry["surface"], id, state: "active" });
  }
  return {
    version: STABILITY_CONTRACT_VERSION,
    snapshot: { version: STABILITY_CONTRACT_VERSION, package: value.package, entries },
    problems: [],
  };
}

/** True when `candidate` is at or after `required`, compared as numeric major, minor, and patch. */
function versionAtLeast(candidate: string, required: string | undefined): boolean {
  if (required === undefined) return false;
  const [candidateMajor = 0, candidateMinor = 0, candidatePatch = 0] = candidate.split(".").map(Number);
  const [requiredMajor = 0, requiredMinor = 0, requiredPatch = 0] = required.split(".").map(Number);
  if (candidateMajor !== requiredMajor) return candidateMajor > requiredMajor;
  if (candidateMinor !== requiredMinor) return candidateMinor > requiredMinor;
  return candidatePatch >= requiredPatch;
}

/**
 * Compares two parsed snapshots. An active entry that disappears is unannounced. A deprecated entry may disappear
 * only when it names a replacement and the candidate reached its `removeIn`.
 */
export function checkStabilityCompatibility(baseline: StabilitySnapshot, candidate: StabilitySnapshot): StabilityReport {
  const present = new Map(candidate.entries.map((entry) => [keyOf(entry), entry]));
  const before = new Set(baseline.entries.map(keyOf));
  const changes: StabilityChange[] = [];
  const problems: StabilityProblem[] = [];
  baseline.entries.forEach((entry, index) => {
    const path = `/entries/${index}`;
    const next = present.get(keyOf(entry));
    if (next === undefined) {
      const deprecated = entry.state === "deprecated";
      const replaced = entry.replacement !== undefined;
      const allowed = deprecated && replaced && versionAtLeast(candidate.package, entry.removeIn);
      changes.push({
        surface: entry.surface,
        id: entry.id,
        change: "removed",
        breaking: true,
        announced: allowed,
        path,
        ...(entry.replacement === undefined ? {} : { replacement: entry.replacement }),
      });
      if (!deprecated) {
        problems.push(problem(path, "stability.unannounced-breaking", `\`${keyOf(entry)}\` is removed, but the baseline still declared it active; deprecate it first.`));
      } else if (!replaced) {
        problems.push(problem(path, "stability.missing-replacement", `\`${keyOf(entry)}\` is removed, but the baseline named no replacement.`));
      } else if (!allowed) {
        problems.push(problem(path, "stability.early-removal", `\`${keyOf(entry)}\` is removed in ${candidate.package}, before the declared removal version ${entry.removeIn ?? "(none)"}.`));
      }
    } else if (entry.state === "active" && next.state === "deprecated") {
      changes.push({ surface: entry.surface, id: entry.id, change: "deprecated", breaking: false, announced: true, path });
    }
  });
  candidate.entries.forEach((entry, index) => {
    if (!before.has(keyOf(entry))) {
      changes.push({ surface: entry.surface, id: entry.id, change: "added", breaking: false, announced: true, path: `/entries/${index}` });
    }
  });
  changes.sort((a, b) => byCode(a.surface, b.surface) || byCode(a.id, b.id) || byCode(a.change, b.change));
  return {
    version: STABILITY_CONTRACT_VERSION,
    baseline: baseline.package,
    candidate: candidate.package,
    passed: problems.length === 0,
    changes,
    problems,
  };
}
