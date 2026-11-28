import { readFile, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

/** The conditions a browser module build matches in a package `exports` map, in addition to `default`. */
const CONDITIONS = new Set(["import", "browser", "default"]);

/** A package file a bare specifier resolved to. */
export interface ResolvedPackage {
  /** Absolute path of the ESM entry file. */
  readonly file: string;
  /** Absolute path of the package folder. */
  readonly dir: string;
  /** The package name. */
  readonly name: string;
  /** The `type` field of the package.json: `module` marks `.js` files as ESM. */
  readonly type: string | undefined;
}

/** Why a specifier did not resolve. */
export interface ResolveFailure {
  readonly reason: string;
}

/** True for a plain mapping. */
function isMapping(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when `path` names a regular file. */
async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Splits `pkg/sub`, `@scope/pkg`, and `@scope/pkg/sub` into the package name and the `.`-led subpath. */
export function splitSpecifier(specifier: string): { readonly name: string; readonly subpath: string } | undefined {
  const parts = specifier.split("/");
  const size = specifier.startsWith("@") ? 2 : 1;
  if (parts.length < size || parts.slice(0, size).some((part) => part === "")) return undefined;
  return { name: parts.slice(0, size).join("/"), subpath: parts.length > size ? `./${parts.slice(size).join("/")}` : "." };
}

/** Picks the target for the active conditions from an `exports` value, honoring object key order and fallback arrays. */
function pickTarget(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const target = pickTarget(item);
      if (target !== undefined) return target;
    }
    return undefined;
  }
  if (isMapping(value)) {
    for (const [key, inner] of Object.entries(value)) {
      if (!CONDITIONS.has(key)) continue;
      const target = pickTarget(inner);
      if (target !== undefined) return target;
    }
  }
  return undefined;
}

/** Looks a subpath up in an `exports` field: an exact key, then a `*` pattern, longest prefix first. */
function fromExports(exportsField: unknown, subpath: string): string | undefined {
  let table: Readonly<Record<string, unknown>>;
  if (isMapping(exportsField) && Object.keys(exportsField).some((key) => key.startsWith("."))) table = exportsField;
  else table = { ".": exportsField };
  if (Object.hasOwn(table, subpath)) return pickTarget(table[subpath]);
  let best: { readonly prefix: string; readonly suffix: string; readonly value: unknown } | undefined;
  for (const [key, value] of Object.entries(table)) {
    const star = key.indexOf("*");
    if (star < 0) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (subpath.startsWith(prefix) && subpath.endsWith(suffix) && subpath.length >= key.length - 1) {
      if (best === undefined || prefix.length > best.prefix.length) best = { prefix, suffix, value };
    }
  }
  if (best === undefined) return undefined;
  const target = pickTarget(best.value);
  if (target === undefined) return undefined;
  return target.replace(/\*/g, subpath.slice(best.prefix.length, subpath.length - best.suffix.length));
}

/** The nearest `node_modules/<name>` folder above `fromDir`, stopping at `root`. */
async function findPackageDir(name: string, fromDir: string, root: string): Promise<string | undefined> {
  let dir = fromDir;
  for (;;) {
    const candidate = join(dir, "node_modules", name);
    if (await isFile(join(candidate, "package.json"))) return candidate;
    if (dir === root || dirname(dir) === dir) return undefined;
    dir = dirname(dir);
  }
}

/**
 * Resolves a bare specifier to an ESM file, as a browser build would: through the package `exports` map with the
 * `import` and `browser` conditions, else the `module` field, else `main`. The search starts in `fromDir` and climbs to
 * `root`, so a package's own dependencies resolve beside it and the rest from the site root's `node_modules`. A target
 * outside the package folder is refused.
 */
export async function resolvePackage(specifier: string, fromDir: string, root: string): Promise<ResolvedPackage | ResolveFailure> {
  const split = splitSpecifier(specifier);
  if (split === undefined) return { reason: "it is not a valid package specifier" };
  const dir = await findPackageDir(split.name, fromDir, root);
  if (dir === undefined) return { reason: `package "${split.name}" is not installed in node_modules` };
  let manifest: Readonly<Record<string, unknown>>;
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    if (!isMapping(parsed)) return { reason: `package "${split.name}" has a package.json that is not an object` };
    manifest = parsed;
  } catch {
    return { reason: `package "${split.name}" has a package.json that cannot be read` };
  }
  let target: string | undefined;
  if (manifest.exports !== undefined && manifest.exports !== null) {
    target = fromExports(manifest.exports, split.subpath);
    if (target === undefined) return { reason: `package "${split.name}" does not export "${split.subpath}" for the import and browser conditions` };
  } else if (split.subpath === ".") {
    const entry = typeof manifest.module === "string" ? manifest.module : typeof manifest.main === "string" ? manifest.main : "index.js";
    target = entry.startsWith(".") ? entry : `./${entry}`;
  } else target = split.subpath;
  const file = resolve(dir, target);
  const rel = relative(dir, file);
  if (rel === ".." || rel.startsWith(`..${sep}`) || rel === "") return { reason: `package "${split.name}" maps "${split.subpath}" outside its own folder` };
  let found = file;
  if (!(await isFile(found))) {
    const probe = [`${file}.js`, join(file, "index.js")];
    let hit: string | undefined;
    for (const candidate of probe) if (hit === undefined && (await isFile(candidate))) hit = candidate;
    if (hit === undefined) return { reason: `package "${split.name}" maps "${split.subpath}" to "${target}", which does not exist` };
    found = hit;
  }
  return { file: found, dir, name: split.name, type: typeof manifest.type === "string" ? manifest.type : undefined };
}
