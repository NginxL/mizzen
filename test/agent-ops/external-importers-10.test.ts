// acc-029-external-importers-10: all four external fixtures import and build twice from the compiled package, byte for byte, with unresolved content accounted for
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const PACKAGE = fileURLToPath(new URL("../../", import.meta.url));
const FIXTURES = fileURLToPath(new URL("../../fixtures/external-importers", import.meta.url));
const TSC = join(PACKAGE, "node_modules", "typescript", "bin", "tsc");
const FORMATS = ["notion", "confluence", "gitbook", "readme"] as const;

interface Cli {
  main(args: readonly string[], io: { log: (message: string) => void; error: (message: string) => void }): Promise<number>;
}

/** Every file under `folder`, relative, with its exact bytes. */
function allFiles(folder: string, prefix = ""): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (const entry of readdirSync(join(folder, prefix), { withFileTypes: true })) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) for (const [child, bytes] of allFiles(folder, path)) files.set(child, bytes);
    else if (entry.isFile()) files.set(path, readFileSync(join(folder, path)));
  }
  return files;
}

test("the compiled package imports every external fixture twice with identical bytes and no network", async () => {
  // Inside the package so the compiled modules resolve its node_modules and inherit `"type": "module"`.
  const parent = mkdtempSync(join(PACKAGE, ".external-importers-10-"));
  try {
    const dist = join(parent, "dist");
    symlinkSync(join(PACKAGE, "schema"), join(parent, "schema"), "dir");
    execFileSync(process.execPath, [TSC, "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", dist], {
      cwd: PACKAGE,
      stdio: "pipe",
    });
    const cli = (await import(pathToFileURL(join(dist, "cli/index.js")).href)) as Cli;

    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      calls.push(String(input));
      throw new Error("the import must stay offline");
    }) as typeof fetch;

    try {
      for (const format of FORMATS) {
        const run = async (name: string) => {
          const logs: string[] = [];
          const status = await cli.main(["import", format, join(FIXTURES, format), "--out", join(parent, name)], {
            log: (message) => logs.push(message),
            error: () => {},
          });
          return { status, report: logs.join("\n"), out: join(parent, name) };
        };
        const first = await run(`${format}-1`);
        const second = await run(`${format}-2`);
        assert.equal(first.status, 0, `${format}: ${first.report}`);
        assert.equal(second.status, 0, `${format}: ${second.report}`);
        assert.equal(
          first.report.split(first.out).join("<out>"),
          second.report.split(second.out).join("<out>"),
          `${format}: both runs report the same migration`,
        );
        assert.match(first.report, /^[1-9]\d* manual item/m, `${format}: unresolved content is accounted for, never silently dropped`);
        assert.match(first.report, /0 errors/);

        const one = allFiles(first.out);
        const two = allFiles(second.out);
        assert.deepEqual([...two.keys()].sort(), [...one.keys()].sort(), `${format}: the second run writes the same files`);
        for (const [path, bytes] of one) assert.deepEqual(two.get(path), bytes, `${format}: ${path} is byte-identical`);
        assert.ok([...one.keys()].includes(".mizzen-import.json"), `${format}: the mapping record is written`);
        assert.ok([...one.keys()].includes("mizzen.yml"), `${format}: the generated config is written`);
      }
    } finally {
      globalThis.fetch = original;
    }
    assert.deepEqual(calls, [], "the end-to-end import made no network request");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
