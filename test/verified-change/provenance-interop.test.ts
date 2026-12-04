// acc-030-provenance-interop: compile the package into a temporary folder and import `verification/proof.js` as a
// consumer of the installed artifact, with no test sources. An independent reader that imports no engine code reads
// every recorded compatibility claim from the emitted in-toto/SLSA statement; malformed and duplicate inputs are
// refused at their positions, and artifact order cannot change the bytes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as ProofModule from "../../src/verification/proof.ts";
import type { ProvenanceInteropInput } from "../../src/contracts/verification.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/provenance-interop/", import.meta.url));

let compiled: string;
let module: typeof ProofModule;

/** One checked-in fixture as decoded JSON. */
function fixture(name: string): any {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8"));
}

/** The values one compatibility claim resolves to; `[]` walks a list. */
function claimValues(root: unknown, claim: string): unknown[] {
  let values: unknown[] = [root];
  for (const part of claim.split(".")) {
    const list = part.endsWith("[]");
    const key = list ? part.slice(0, -2) : part;
    values = values.flatMap((value) => {
      const found = typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
      if (list) return Array.isArray(found) ? found : [];
      return found === undefined ? [] : [found];
    });
  }
  return values;
}

/** What the independent reader takes from the statement, without engine code. */
interface ReadStatement {
  readonly type: string;
  readonly predicateType: string;
  readonly repository: string;
  readonly commit: string;
  readonly build: string;
  readonly snapshot: string;
  readonly builder: string;
  readonly artifacts: readonly { readonly name: string; readonly sha256: string }[];
}

/** Reads an in-toto Statement v1 with a SLSA provenance v1 predicate, as a consumer would. */
function readIndependently(text: string): ReadStatement {
  const value = JSON.parse(text) as any;
  assert.equal(value._type, "https://in-toto.io/Statement/v1");
  assert.equal(value.predicateType, "https://slsa.dev/provenance/v1");
  const source = value.predicate.buildDefinition.externalParameters.source;
  return {
    type: value._type,
    predicateType: value.predicateType,
    repository: source.repository,
    commit: source.commit,
    build: source.build,
    snapshot: value.predicate.buildDefinition.externalParameters.snapshot.id,
    builder: value.predicate.runDetails.builder.id,
    artifacts: value.subject.map((subject: any) => ({ name: subject.name, sha256: subject.digest.sha256 })),
  };
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "provenance-interop-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  module = (await import(pathToFileURL(join(compiled, "dist", "verification", "proof.js")).href)) as typeof ProofModule;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("#1611 the installed package emits the fixture bytes and an independent reader resolves every claim", () => {
  const expected = fixture("expected.json");
  const input = fixture("input.json") as ProvenanceInteropInput;
  const result = module.buildProvenanceStatement(input);
  assert.deepEqual(result.problems, []);
  assert.ok(result.statement !== undefined);
  assert.equal(module.PROVENANCE_INTEROP_VERSION, 1);

  const text = module.canonicalProvenanceStatement(result.statement);
  assert.equal(text, readFileSync(join(FIXTURE, expected.canonical), "utf8"));

  const statement = JSON.parse(text) as Record<string, unknown>;
  for (const claim of expected.compatibility) {
    assert.ok(claimValues(statement, claim).length > 0, `${claim} is present in the emitted statement`);
  }

  const read = readIndependently(text);
  assert.equal(read.repository, input.source.identity.id);
  assert.equal(read.commit, input.source.identity.commit);
  assert.equal(read.build, input.source.identity.build);
  assert.equal(read.snapshot, input.source.snapshot);
  assert.equal(read.builder, input.builder.id);
  assert.deepEqual(
    read.artifacts,
    [...input.artifacts]
      .map((artifact) => ({ name: artifact.name, sha256: artifact.sha256 }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  );
});

test("#1611 artifact order cannot change the installed bytes", () => {
  const input = fixture("input.json") as ProvenanceInteropInput;
  const first = module.buildProvenanceStatement(input);
  const second = module.buildProvenanceStatement({ ...input, artifacts: [...input.artifacts].reverse() });
  assert.ok(first.statement !== undefined && second.statement !== undefined);
  assert.equal(module.canonicalProvenanceStatement(first.statement), module.canonicalProvenanceStatement(second.statement));
});

test("#1611 malformed, duplicate, and empty artifact inputs are refused at their positions", () => {
  const expected = fixture("expected.json");
  for (const entry of expected.invalidInputs) {
    const result = module.buildProvenanceStatement(fixture(entry.fixture));
    assert.equal(result.statement, undefined, `${entry.fixture} is refused`);
    assert.deepEqual(
      result.problems.map(({ path, code }: { path: string; code: string }) => ({ path, code })),
      entry.problems,
      `${entry.fixture} problems`,
    );
  }

  const input = fixture("input.json") as ProvenanceInteropInput;
  const empty = module.buildProvenanceStatement({ ...input, artifacts: [] });
  assert.equal(empty.statement, undefined);
  assert.deepEqual(
    empty.problems.map(({ path, code }: { path: string; code: string }) => ({ path, code })),
    expected.emptyArtifacts,
  );
});
