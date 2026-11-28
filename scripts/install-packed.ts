// Install the tested tarballs as an npm consumer using the two source checkouts' locked dependencies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [directory, mizzenTarball, lateenDirectory, lateenTarball] = process.argv.slice(2);
if (!directory || !mizzenTarball || ![4, 6].includes(process.argv.length)) {
  throw new Error("Usage: install-packed.ts <project directory> <mizzen tarball> [<lateen directory> <lateen tarball>]");
}

const mizzen = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
const lateen = lateenDirectory && JSON.parse(readFileSync(join(lateenDirectory, "package-lock.json"), "utf8"));
const lock = lateen || mizzen;
const manifest = { private: true, dependencies: {} as Record<string, string> };

function addTarball(tarball: string, root: Record<string, unknown>): void {
  const path = resolve(tarball);
  const packed = JSON.parse(execFileSync("tar", ["-xOf", path, "package/package.json"], { encoding: "utf8" }));
  const { name, version, dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta, engines, bin } = packed;
  for (const key of ["name", "version", "dependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta", "engines", "bin"]) {
    assert.deepEqual(packed[key], root[key], `${name}: ${key} must match the source lockfile`);
  }
  const resolved = `file:${path}`;
  const integrity = createHash("sha512").update(readFileSync(path)).digest("base64");
  manifest.dependencies[name] = resolved;
  lock.packages[`node_modules/${name}`] = {
    version, dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta,
    engines, bin, resolved, integrity: `sha512-${integrity}`,
  };
}

if (lateen) {
  const preact = "node_modules/preact";
  // Lateen's tree already provides Preact and its peers. Keep Mizzen's separately locked packages scoped to Mizzen.
  const scope = "node_modules/@velella/mizzen/";
  for (const location of Object.keys(lock.packages)) {
    if (location.startsWith(scope)) delete lock.packages[location];
  }
  for (const [location, entry] of Object.entries(mizzen.packages)) {
    if (location && location !== preact) lock.packages[scope + location] = entry;
  }
  manifest.dependencies.preact = lateen.packages[preact].version;
  addTarball(lateenTarball, lateen.packages[""]);
}

addTarball(mizzenTarball, mizzen.packages[""]);
lock.packages[""] = manifest;
mkdirSync(directory, { recursive: true });
writeFileSync(join(directory, "package.json"), JSON.stringify(manifest));
writeFileSync(join(directory, "package-lock.json"), JSON.stringify(lock));
execFileSync("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
  cwd: directory,
  stdio: "inherit",
});
