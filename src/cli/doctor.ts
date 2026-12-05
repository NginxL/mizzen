/**
 * `mizzen doctor [dir] [--format text|json|sarif] [--theme <dir>] [--out <dir>]`: a preflight of one site.
 *
 * It checks the runtime, the config, the content, the theme, the render, and the output, and reports through the
 * engine's diagnostics contract, so `--format json` and `--format sarif` work as they do for `check`. A site with an
 * error exits 1; a clean site exits 0. By default the build is temporary. With `--out`, the build writes its
 * output there so callers can use it after a successful check.
 *
 * The content and theme checks run on their own before the build, so a site without a theme still gets its content
 * checked, and a build that throws does not discard what those checks already found. {@link doctorReport} returns every
 * check's outcome as well as the findings; a skipped check also appears as an `info` finding, so machine-readable
 * output can tell a complete run from a partial one.
 */
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig } from "../config/load.ts";
import { loadCollections } from "../data/collections.ts";
import { readLock } from "../data/lock.ts";
import { staleSnapshots } from "../data/snapshot.ts";
import type { DataStats, Diagnostic, SiteConfig } from "../contracts/index.ts";
import { buildModel } from "../model/build.ts";
import { build } from "../pipeline/build.ts";
import { createDiagnostics, sortDiagnostics } from "../pipeline/diagnostics.ts";
import { loadRegistry } from "../render/registry.ts";
import { driftDiagnosticsOf } from "../outputs/drift-report.ts";
import { coverageDiagnostics, type DoctorCheck, type DoctorCheckId, type DoctorReport } from "./doctor-report.ts";

/** The oldest Node.js major the engine runs on, from `engines` in package.json. */
export const MIN_NODE_MAJOR = 24;

/** Options of {@link doctor}. */
export interface DoctorOptions {
  /** The site root: the folder that holds `mizzen.yml`. */
  readonly root: string;
  /** The theme root, already resolved by the CLI; without it the check stops at the content. */
  readonly themeRoot?: string;
  /** Layout for a page that names none, as `build` and `check` use. */
  readonly defaultLayout?: string;
  /** Where to write the checked build. By default the build output is temporary. */
  readonly out?: string;
  /** The Node version to check, such as `process.versions.node`; tests pass another. Default: this process's. */
  readonly nodeVersion?: string;
  /** Today as `YYYY-MM-DD`, supplied by the caller; without it no snapshot is checked for age. */
  readonly today?: string;
}

/** Help added to a config finding that does not carry its own, so every config finding is actionable. */
const CONFIG_HELP = "Fix the value named in the message; schema/config.schema.json lists every key and type.";

/** Help added to a check that could not run, pointing back at the finding that explains why. */
const CHECK_HELP = "Fix the finding named above, then run `mizzen doctor` again.";

/** Stable reasons a check can be skipped; the coverage finding repeats the one that applies. */
const SKIP_CONFIG = "the site config could not be read";
const SKIP_NO_THEME = "no theme root was found for this site";
const SKIP_BUILD = "the build check could not finish";

/** The runtime check: an error only when this Node.js is older than {@link MIN_NODE_MAJOR}. */
export function runtimeDiagnostic(version: string = process.versions.node): Diagnostic | undefined {
  const major = Number(version.split(".", 1)[0]);
  if (Number.isInteger(major) && major >= MIN_NODE_MAJOR) return undefined;
  return {
    id: "doctor.node-version",
    severity: "error",
    message: `Node.js ${version} is older than ${MIN_NODE_MAJOR}, the oldest version Mizzen runs on.`,
    help: `Upgrade to Node.js ${MIN_NODE_MAJOR} or later.`,
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isError(finding: Diagnostic): boolean {
  return finding.severity === "error";
}

/** The identity of a finding, for dropping the copies a later stage makes of an earlier stage's finding. */
function diagnosticKey(finding: Diagnostic): string {
  const pos = finding.pos;
  const where = pos === undefined ? "" : `${pos.file}:${pos.line}:${pos.column}:${pos.endLine}:${pos.endColumn}`;
  return `${finding.id}\u0000${finding.severity}\u0000${finding.message}\u0000${where}`;
}

function passed(id: DoctorCheckId): DoctorCheck {
  return { id, state: "passed" };
}

function failed(id: DoctorCheckId, reason: string): DoctorCheck {
  return { id, state: "failed", reason };
}

function skipped(id: DoctorCheckId, reason: string): DoctorCheck {
  return { id, state: "skipped", reason };
}

/** Counts a noun, so a summary line reads `1 record` and `2 records`. */
function counted(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * One `info` finding that says what the build read from the collections, and which collections have no schema. It is
 * left out for a site that declares no collection, so a clean site's report stays empty.
 */
function dataSummary(stats: DataStats): Diagnostic | undefined {
  if (stats.collections === 0) return undefined;
  const unchecked =
    stats.unchecked.length === 0
      ? ""
      : ` No schema, so unchecked: ${stats.unchecked.map((name) => `"${name}"`).join(", ")}.`;
  return {
    id: "doctor.data-summary",
    severity: "info",
    message: `Data: ${counted(stats.collections, "collection")}, ${stats.loaded} loaded, ${stats.read} read, ${counted(stats.kept, "record")} kept, ${stats.skipped} skipped, ${counted(stats.schemas, "schema")}.${unchecked}`,
    help: "Set `collections.<name>.schema` to check a collection's records, and `onInvalid: skip` to build without an invalid one.",
  };
}

/**
 * One `info` finding that counts the links to other projects that fail or changed. It is left out for a site with no
 * `network` key, so a site outside a network sees nothing new.
 */
function networkSummary(model: Awaited<ReturnType<typeof buildModel>>): Diagnostic | undefined {
  const network = model.site.network;
  if (network === undefined) return undefined;
  const links = model.diagnostics.filter((found) => found.id.startsWith("network.link-"));
  const errors = links.filter((found) => found.severity === "error").length;
  const changed = links.filter((found) => found.severity === "warning").length;
  return {
    id: "doctor.network-summary",
    severity: "info",
    message: `Network: project "${network.current}" with ${counted(network.projects.length, "public project")}; project links: ${errors} broken, ${changed} to a changed page.`,
    help: "Run `mizzen network update` to refresh the lock, and `mizzen network update --accept` once changed pages are reviewed.",
  };
}

/** Sorted findings, with a help line on every config finding that has none. */
function finalize(all: readonly Diagnostic[]): readonly Diagnostic[] {
  return sortDiagnostics(
    all.map((found) =>
      found.id.startsWith("config.") && found.help === undefined ? { ...found, help: CONFIG_HELP } : found,
    ),
  );
}

/**
 * Checks the site at `options.root` without writing to it, and returns the findings only.
 *
 * This is the CLI's entry point; {@link doctorReport} also returns the outcome of every declared check.
 */
export async function doctor(options: DoctorOptions): Promise<readonly Diagnostic[]> {
  return (await doctorReport(options)).diagnostics;
}

/**
 * Checks the site at `options.root` and accounts for every declared check.
 *
 * The runtime, config, content, and theme checks run first and independently: a missing theme still leaves the content
 * checked, and a missing source still leaves the theme checked. Content and data are separate checks: a config, page,
 * or theme finding fails `content`, while a collection finding fails `data` and leaves `content` alone. An `info`
 * summary says how many collections and records were read and how many have a schema. The render and output checks run
 * together in one build, so a finding from either stage is reported once. A check whose input
 * is missing, or whose stage throws, is marked `skipped` with a stable reason, and that reason is also an `info`
 * finding so text, JSON, and SARIF say what did not run. Findings come back sorted, so all three formats stay stable.
 */
export async function doctorReport(options: DoctorOptions): Promise<DoctorReport> {
  const diagnostics = createDiagnostics();
  const checks: DoctorCheck[] = [];
  const reported = new Set<string>();
  /** Reports the findings this run has not reported yet, and returns the ones that were new. */
  const publish = (findings: readonly Diagnostic[]): Diagnostic[] => {
    const fresh: Diagnostic[] = [];
    for (const found of findings) {
      const key = diagnosticKey(found);
      if (reported.has(key)) continue;
      reported.add(key);
      diagnostics.report(found);
      fresh.push(found);
    }
    return fresh;
  };

  const runtime = runtimeDiagnostic(options.nodeVersion);
  if (runtime !== undefined) publish([runtime]);
  checks.push(runtime === undefined ? passed("runtime") : failed("runtime", "Node.js is too old"));

  const root = resolve(options.root);
  const themeRoot = options.themeRoot === undefined ? undefined : resolve(options.themeRoot);

  let config: SiteConfig | undefined;
  let source: string | undefined;
  let sourceName: string | undefined;
  try {
    const loaded = loadConfig(root);
    publish(loaded.diagnostics);
    config = loaded.config;
    sourceName = loaded.config.source;
    source = resolve(root, loaded.config.source);
    checks.push(loaded.diagnostics.some(isError) ? failed("config", "the site config has errors") : passed("config"));
  } catch (err) {
    diagnostics.error("doctor.config-unreadable", `Cannot read the site config: ${messageOf(err)}`, {
      help: "Make mizzen.yml readable, then run `mizzen doctor` again.",
    });
    checks.push(failed("config", SKIP_CONFIG));
  }

  const sourceExists = source !== undefined && (await exists(source));
  const missingSource = `the source folder "${sourceName ?? ""}" does not exist`;

  let model: Awaited<ReturnType<typeof buildModel>> | undefined;
  if (source === undefined) {
    checks.push(skipped("content", SKIP_CONFIG));
  } else if (!sourceExists) {
    diagnostics.error("doctor.source-missing", `The source folder "${sourceName ?? ""}" does not exist under "${root}".`, {
      help: "Create it, or set `source` in mizzen.yml to the folder that holds the site's pages.",
    });
    checks.push(skipped("content", missingSource));
  } else {
    try {
      const built = await buildModel(root);
      model = built;
      publish(built.diagnostics);
      const network = networkSummary(built);
      if (network !== undefined) publish([network]);
      const contentErrors = built.diagnostics.some(
        (found) => isError(found) && !found.id.startsWith("config.") && !found.id.startsWith("data."),
      );
      checks.push(contentErrors ? failed("content", "the content check found errors") : passed("content"));
    } catch (err) {
      diagnostics.error("doctor.content-failed", `The content check could not run: ${messageOf(err)}`, { help: CHECK_HELP });
      checks.push(failed("content", "the content check could not run"));
    }
  }

  // Drift is only a gate when its report is enabled; a hand-written `site.data.drift` never hides a fresh finding.
  if (config === undefined) {
    checks.push(skipped("drift", SKIP_CONFIG));
  } else if (config.outputs["drift-report"] === false) {
    checks.push(skipped("drift", "the drift report is turned off by `outputs`"));
  } else if (model === undefined) {
    checks.push(skipped("drift", source === undefined ? SKIP_CONFIG : missingSource));
  } else {
    try {
      const findings = await driftDiagnosticsOf(model.site, { root, data: { pages: {} } });
      publish(findings);
      checks.push(findings.some(isError) ? failed("drift", "the drift check found errors") : passed("drift"));
    } catch (err) {
      diagnostics.error("doctor.drift-failed", `The drift check could not run: ${messageOf(err)}`, { help: CHECK_HELP });
      checks.push(failed("drift", "the drift check could not run"));
    }
  }

  // Data is checked from the config alone, so a missing pages folder cannot skip it: collections are their own input.
  if (config === undefined) {
    checks.push(skipped("data", SKIP_CONFIG));
  } else {
    try {
      const collected = await loadCollections({ root, config });
      publish(collected.diagnostics);
      const dataErrors = collected.diagnostics.some(isError);
      checks.push(dataErrors ? failed("data", "the data check found errors") : passed("data"));
      const summary = dataSummary(collected.stats);
      if (summary !== undefined) publish([summary]);
      if (config.api !== undefined) {
        diagnostics.info(
          "doctor.api-headers",
          config.api.headers === true
            ? "`api.headers` writes a `_headers` file; it only takes effect on a host that reads one, and the docs name the hosts that do."
            : "The data API writes no `_headers` file, so the host's own CORS and cache rules apply to `/api/*`.",
          { help: "Set `api.headers: true` to write one, and check that your host reads a `_headers` file." },
        );
      }
      if (options.today !== undefined && config.snapshot?.maxAgeDays !== undefined) {
        const pinned = await readLock(root);
        for (const stale of staleSnapshots(pinned.lock.snapshots, config.snapshot.maxAgeDays, options.today)) {
          diagnostics.warn(
            "doctor.snapshot-stale",
            `The snapshot of collection "${stale.collection}" was captured ${stale.capturedAt}, ${stale.ageDays} days before ${options.today}; snapshot.maxAgeDays is ${config.snapshot.maxAgeDays}.`,
            { help: `Update the data, then run \`mizzen data snapshot ${stale.collection}\` (or \`mizzen data fetch\`) to record a new snapshot.` },
          );
        }
      }
    } catch (err) {
      diagnostics.error("doctor.data-failed", `The data check could not run: ${messageOf(err)}`, { help: CHECK_HELP });
      checks.push(failed("data", "the data check could not run"));
    }
  }

  if (themeRoot === undefined) {
    diagnostics.error("doctor.missing-theme", "No theme root was found for this site, so its pages cannot be rendered.", {
      help: "Pass `--theme <dir>`, or set `theme.name` in the site config to a folder or package.",
    });
    checks.push(skipped("theme", SKIP_NO_THEME));
  } else {
    try {
      const registry = await loadRegistry(themeRoot, { siteRoot: root, overrides: config?.theme.overrides });
      publish(registry.diagnostics);
      checks.push(registry.diagnostics.some(isError) ? failed("theme", "the theme check found errors") : passed("theme"));
    } catch (err) {
      diagnostics.error("doctor.theme-failed", `The theme check could not run: ${messageOf(err)}`, { help: CHECK_HELP });
      checks.push(failed("theme", "the theme check could not run"));
    }
  }

  if (source === undefined || !sourceExists || themeRoot === undefined) {
    const reason = source === undefined ? SKIP_CONFIG : !sourceExists ? missingSource : SKIP_NO_THEME;
    checks.push(skipped("render", reason), skipped("output", reason));
  } else {
    let out = options.out;
    let temporary: string | undefined;
    if (out === undefined) {
      temporary = await mkdtemp(join(tmpdir(), "mizzen-doctor-"));
      out = join(temporary, "out");
    }
    try {
      const result = await build({
        root,
        out,
        themeRoot,
        ...(options.defaultLayout === undefined ? {} : { defaultLayout: options.defaultLayout }),
      });
      const fresh = publish(result.diagnostics);
      const renderErrors = result.diagnostics.some((found) => isError(found) && found.id.startsWith("render."));
      checks.push(renderErrors ? failed("render", "the render check found errors") : passed("render"));
      // A remaining error was produced only by the full build, so it belongs to the output stage.
      const outputErrors = fresh.some((found) => isError(found) && !found.id.startsWith("render."));
      checks.push(outputErrors ? failed("output", "the output check found errors") : passed("output"));
    } catch (err) {
      diagnostics.error("doctor.build-failed", `The build check could not run: ${messageOf(err)}`, { help: CHECK_HELP });
      checks.push(skipped("render", SKIP_BUILD), skipped("output", SKIP_BUILD));
    } finally {
      if (temporary !== undefined) await rm(temporary, { recursive: true, force: true });
    }
  }

  for (const found of coverageDiagnostics(checks)) diagnostics.report(found);
  return { checks, diagnostics: finalize(diagnostics.all) };
}
