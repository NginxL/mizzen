// acc-030-verified-change-spec: two independent producers write byte-identical canonical bytes from the compiled
// package, and the packaged schema refuses a missing base or invalid scope, so an absent or unexecuted case cannot
// pass the release gate. The package is compiled into a temporary folder, so this exercises what a consumer installs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/verified-change-spec/", import.meta.url));
const TARGET = "0f2a42dda2ea02ba2f666112504eafd08e8b6320f7761469037398f820d4c713";
const BUILD = "5".repeat(64);

interface ExpectedCase {
  readonly fixture: string;
  readonly id?: string;
  readonly canonical?: string;
  readonly problems?: readonly { readonly path: string; readonly code: string }[];
}

interface Expected {
  readonly cases: readonly ExpectedCase[];
}

let compiled: string;

before(() => {
  compiled = mkdtempSync(join(tmpdir(), "verified-change-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
});

after(() => rmSync(compiled, { recursive: true, force: true }));

/** Loads one module from the compiled package, as a consumer installs it. */
async function installed<T>(path: string): Promise<T> {
  return (await import(pathToFileURL(join(compiled, path)).href)) as T;
}

/** Reads one fixture as decoded JSON. */
function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(DIR, name), "utf8"));
}

/**
 * A second producer that never reads the fixture: it assembles the same change from its own constants, with every
 * object and list in a different order. Identical bytes therefore prove canonicalization, not a shared code path.
 */
function producerB(): unknown {
  return {
    acceptance: [
      {
        evidence: ["build-2026"],
        check: "receipts/build-2026.json",
        statement: "The target snapshot has a build receipt.",
        id: "build-receipt",
      },
      {
        evidence: ["test-install"],
        check: "test/install.test.ts",
        statement: "The install page still builds and its tests pass.",
        id: "install-tests",
      },
    ],
    evidence: [
      { snapshot: TARGET, ref: "receipts/build-2026.json", id: "build-2026" },
      { snapshot: TARGET, ref: "test/install.test.ts", id: "test-install" },
    ],
    scope: {
      files: ["docs/guide/install.md"],
      records: [],
      symbols: ["build"],
      blocks: ["install-steps"],
      pages: ["/guide/setup/", "/guide/install/"],
    },
    target: {
      files: { "mizzen.yml": "4".repeat(64), "docs/guide/install.md": "3".repeat(64) },
    },
    base: {
      files: { "mizzen.yml": "2".repeat(64), "docs/guide/install.md": "1".repeat(64) },
    },
    source: {
      span: { endColumn: 1, endLine: 9, column: 1, line: 3, file: "docs/guide/install.md" },
      path: "docs/guide/install.md",
      repository: { build: BUILD, commit: "0123456789abcdef0123456789abcdef01234567", id: "velella-sh-mizzen" },
    },
    version: 1,
  };
}

test("#1591 the installed package and schema pass every checked-in case", async () => {
  const envelopeModule = await installed<typeof import("../../src/verified-change/envelope.ts")>("dist/verified-change/envelope.js");
  const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
  const schema = JSON.parse(readFileSync(join(PACKAGE, "schema", "change-envelope.schema.json"), "utf8")) as object;
  const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

  const expected = fixture("expected.json") as Expected;
  const fixtures = readdirSync(DIR).filter((name) => name.endsWith(".json") && name !== "expected.json" && !name.endsWith(".canonical.json")).sort();
  assert.deepEqual(fixtures, expected.cases.map((entry) => entry.fixture).sort(), "every fixture has an expected result");

  for (const entry of expected.cases) {
    const value = fixture(entry.fixture);
    const result = envelopeModule.parseChangeEnvelope(value);
    assert.deepEqual(
      result.problems.map(({ path, code }) => ({ path, code })),
      entry.problems ?? [],
      `${entry.fixture} problems`,
    );
    for (const problem of result.problems) assert.ok(problem.message.length > 0, `${entry.fixture} records a message`);

    if ((entry.problems?.length ?? 0) > 0) {
      assert.equal(result.envelope, undefined, `${entry.fixture} is refused`);
      assert.equal(validate(value), false, `${entry.fixture} fails the installed schema`);
      continue;
    }

    assert.ok(result.envelope !== undefined, `${entry.fixture} parses`);
    assert.equal(validate(value), true, `${entry.fixture} passes the installed schema`);
    assert.equal(result.envelope.id, entry.id, `${entry.fixture} derives the expected id`);
    assert.match(result.envelope.id, /^[0-9a-f]{64}$/u);
    assert.ok(entry.canonical !== undefined, `${entry.fixture} names its canonical bytes`);
    const canonical = envelopeModule.canonicalChangeEnvelope(result.envelope);
    assert.equal(canonical, readFileSync(join(DIR, entry.canonical), "utf8"), `${entry.fixture} writes the checked-in bytes`);
    assert.equal(validate(JSON.parse(canonical)), true, `${entry.fixture} canonical bytes pass the installed schema`);
  }
});

test("#1591 two independent producers give byte-identical canonical envelopes", async () => {
  const envelopeModule = await installed<typeof import("../../src/verified-change/envelope.ts")>("dist/verified-change/envelope.js");
  const expected = fixture("expected.json") as Expected;
  const canonical = fixture("valid.canonical.json") as Record<string, unknown>;

  const first = envelopeModule.parseChangeEnvelope(fixture("valid.json"));
  const second = envelopeModule.parseChangeEnvelope(producerB());
  assert.deepEqual(first.problems, []);
  assert.deepEqual(second.problems, []);
  assert.ok(first.envelope !== undefined && second.envelope !== undefined);

  assert.equal(envelopeModule.canonicalChangeEnvelope(second.envelope), envelopeModule.canonicalChangeEnvelope(first.envelope));
  assert.equal(envelopeModule.canonicalChangeEnvelope(first.envelope), readFileSync(join(DIR, "valid.canonical.json"), "utf8"));
  assert.deepEqual(JSON.parse(envelopeModule.canonicalChangeEnvelope(second.envelope)), canonical);
  assert.equal(first.envelope.id, second.envelope.id);
  assert.equal(first.envelope.id, expected.cases.find((entry) => entry.fixture === "valid.json")?.id);
});
