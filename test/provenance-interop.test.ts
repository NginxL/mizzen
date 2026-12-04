// acc-030-provenance-interop contract: the version 1 input schema accepts the checked-in input and refuses the
// invalid ones, and a reader that does not import the engine reads every compatibility claim from the checked-in
// in-toto/SLSA statement. Only the fields named in expected.json are claimed.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import type { ProvenanceInteropInput } from "../src/contracts/verification.ts";
import {
  buildProvenanceStatement,
  canonicalProvenanceStatement,
  PROVENANCE_INTEROP_VERSION,
} from "../src/verification/proof.ts";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
const DIR = fileURLToPath(new URL("fixtures/verified-change/provenance-interop/", import.meta.url));

/** One checked-in fixture as decoded JSON. */
function fixture(name: string): any {
  return JSON.parse(readFileSync(join(DIR, name), "utf8"));
}

/** The values one compatibility claim resolves to in a statement; `[]` walks a list. */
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

/** What an independent reader takes from the statement, without engine code. */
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

test("#1603 the version 1 schema accepts the valid fixture and refuses the invalid ones", () => {
  const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
  const schema = JSON.parse(readFileSync(join(PACKAGE, "schema", "provenance-interop.schema.json"), "utf8")) as object;
  const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

  assert.equal(validate(fixture("input.json")), true);
  assert.equal(validate(fixture("duplicate-artifact.json")), true, "duplicate names are a cross-field rule");
  assert.equal(validate(fixture("invalid-input.json")), false);
  assert.ok(validate.errors !== null);

  const expected = fixture("expected.json");
  for (const entry of expected.invalidInputs) assert.ok(fixture(entry.fixture) !== undefined, `${entry.fixture} exists`);
  assert.deepEqual(
    readdirSync(DIR).filter((name) => name.endsWith(".json") && name !== "expected.json" && name !== "expected.statement.json").sort(),
    ["duplicate-artifact.json", "input.json", "invalid-input.json"],
    "every input fixture is covered",
  );
});

test("#1603 an independent reader resolves exactly the recorded compatibility claims", () => {
  const expected = fixture("expected.json");
  const text = readFileSync(join(DIR, expected.canonical), "utf8");
  const statement = JSON.parse(text) as Record<string, unknown>;

  assert.deepEqual(Object.keys(statement).sort(), ["_type", "predicate", "predicateType", "subject"]);
  for (const claim of expected.compatibility) {
    assert.ok(claimValues(statement, claim).length > 0, `${claim} is present in the fixture`);
  }

  const input = fixture("input.json") as ProvenanceInteropInput;
  const read = readIndependently(text);
  assert.equal(read.type, "https://in-toto.io/Statement/v1");
  assert.equal(read.predicateType, "https://slsa.dev/provenance/v1");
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

test("#1608 the mapper writes the checked-in canonical statement", () => {
  const expected = fixture("expected.json");
  const result = buildProvenanceStatement(fixture("input.json"));
  assert.deepEqual(result.problems, []);
  assert.ok(result.statement !== undefined);
  assert.equal(PROVENANCE_INTEROP_VERSION, 1);
  assert.equal(
    canonicalProvenanceStatement(result.statement),
    readFileSync(join(DIR, expected.canonical), "utf8"),
    "the bytes match the fixture an independent reader checks",
  );
});

test("#1608 artifact order does not change the statement bytes", () => {
  const input = fixture("input.json") as ProvenanceInteropInput;
  const first = buildProvenanceStatement(input);
  const second = buildProvenanceStatement({ ...input, artifacts: [...input.artifacts].reverse() });
  assert.ok(first.statement !== undefined && second.statement !== undefined);
  assert.equal(canonicalProvenanceStatement(first.statement), canonicalProvenanceStatement(second.statement));

  const text = canonicalProvenanceStatement(first.statement);
  assert.doesNotMatch(text, /\d{4}-\d{2}-\d{2}T/u, "the statement carries no clock");
  assert.doesNotMatch(text, /\/Users\/|\/tmp\//u, "the statement carries no host path");
});

test("#1608 invalid fixtures are refused with positioned diagnostics", () => {
  const expected = fixture("expected.json");
  for (const entry of expected.invalidInputs) {
    const result = buildProvenanceStatement(fixture(entry.fixture));
    assert.equal(result.statement, undefined, `${entry.fixture} is refused`);
    assert.deepEqual(
      result.problems.map(({ path, code }) => ({ path, code })),
      entry.problems,
      `${entry.fixture} problems`,
    );
    for (const problem of result.problems) assert.ok(problem.message.length > 0);
  }
});

test("#1608 an empty artifact list is refused", () => {
  const input = fixture("input.json") as ProvenanceInteropInput;
  const result = buildProvenanceStatement({ ...input, artifacts: [] });
  assert.equal(result.statement, undefined);
  assert.deepEqual(
    result.problems.map(({ path, code }) => ({ path, code })),
    fixture("expected.json").emptyArtifacts,
  );
});

test("#1608 missing and mistyped fields are refused before any statement exists", () => {
  const missing = buildProvenanceStatement({});
  assert.equal(missing.statement, undefined);
  assert.deepEqual(
    missing.problems.map(({ code }) => code),
    ["provenance.missing", "provenance.missing", "provenance.missing", "provenance.missing"],
  );

  const mistyped = buildProvenanceStatement({ version: 1, source: "x", builder: 1, artifacts: "x" });
  assert.equal(mistyped.statement, undefined);
  assert.deepEqual(mistyped.problems.map(({ code }) => code), ["provenance.type", "provenance.type", "provenance.type"]);
});

test("#1608 a whitespace-only artifact name is refused", () => {
  const input = fixture("input.json") as ProvenanceInteropInput;
  const result = buildProvenanceStatement({
    ...input,
    artifacts: [{ name: "   ", sha256: "a".repeat(64) }],
  });
  assert.equal(result.statement, undefined);
  assert.deepEqual(
    result.problems.map(({ path, code }) => ({ path, code })),
    [{ path: "/artifacts/0/name", code: "provenance.invalid-artifact" }],
  );
});
