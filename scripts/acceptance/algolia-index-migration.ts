import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AcceptanceCase } from "./cases.ts";

const ARTIFACT = "search-migration.json";
const SOURCE = "algolia.json";
const FIXTURE = new URL("../../test/fixtures/verified-change/algolia-index-migration/", import.meta.url);

export const algoliaIndexMigration: AcceptanceCase = {
  id: "acc-030-algolia-index-migration",
  title: "Migrate successive Algolia exports with a reproducible lock and positioned diagnostics",
  run({ dir, mizzen }) {
    const input = join(dir, "input");
    cpSync(FIXTURE, input, { recursive: true });
    const read = (path: string): string => readFileSync(path, "utf8");
    const expected = JSON.parse(read(join(input, "expected.json")));
    const first = join(input, "first");
    const next = join(input, "next");
    const firstSource = read(join(first, SOURCE));
    const nextSource = read(join(next, SOURCE));
    const run = (source: string, ...args: string[]) => mizzen(["import", "algolia", source, ...args], dir);

    const preview = run(first);
    assert.equal(preview.status, 0, preview.stderr);
    assert.equal(preview.stderr, expected.firstDiagnostics);
    assert.deepEqual(readdirSync(first), [SOURCE]);
    assert.deepEqual(readdirSync(dir), ["input"]);
    assert.doesNotMatch(`${preview.stdout}${preview.stderr}`, /test-credential-must-not-leak/u);
    assert.deepEqual(JSON.parse(preview.stdout).manifest, expected.firstManifest);
    assert.deepEqual(JSON.parse(preview.stdout).search.documents.map(({ id }: { id: string }) => id), ["install-fa", "retired-en"]);

    const blocked = join(dir, "blocked");
    assert.equal(run(first, "--out", blocked, "--fail-on-manual").status, 1);
    assert.equal(existsSync(blocked), false);
    const firstOut = join(dir, "first");
    const written = run(first, "--out", firstOut, "--fail-on-manual", "--allow", "algolia.unsupported");
    assert.equal(written.status, 0, written.stderr);
    const previous = join(firstOut, ARTIFACT);
    assert.equal(read(previous), preview.stdout);

    const nextOut = join(dir, "next");
    const migrated = run(next, "--previous", previous, "--out", nextOut);
    assert.equal(migrated.status, 0, migrated.stderr);
    assert.equal(migrated.stderr, "");
    const artifact = read(join(nextOut, ARTIFACT));
    assert.deepEqual(JSON.parse(artifact), expected.nextArtifact);
    assert.equal(run(next, "--previous", previous).stdout, artifact);
    assert.equal(read(previous), preview.stdout);

    const reordered = join(dir, "reordered");
    mkdirSync(reordered);
    const snapshot = JSON.parse(nextSource);
    snapshot.records.reverse();
    snapshot.records[0].facets.platform = ["Linux", "Linux"];
    writeFileSync(join(reordered, SOURCE), JSON.stringify(snapshot));
    assert.equal(run(reordered, "--previous", previous).stdout, artifact);

    const denied = run(next, "--out", nextOut);
    assert.equal(denied.status, 1);
    assert.match(denied.stderr, /:1:1  algolia\.destination/u);
    assert.equal(read(join(nextOut, ARTIFACT)), artifact);
    const nested = join(next, "nested", "out");
    assert.equal(run(next, "--out", nested).status, 1);
    assert.equal(existsSync(join(next, "nested")), false);

    const malformedOut = join(dir, "malformed");
    const malformed = run(join(input, "invalid"), "--out", malformedOut);
    assert.equal(malformed.status, 1);
    assert.equal(malformed.stdout, "");
    assert.equal(malformed.stderr, expected.invalidDiagnostics);
    assert.equal(existsSync(malformedOut), false);

    const tampered = join(dir, "tampered.json");
    writeFileSync(tampered, preview.stdout.replace("Retired guide", "Changed guide"));
    const rejected = run(next, "--previous", tampered, "--out", malformedOut);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /^search-migration\.json:1:1  algolia\.previous/u);
    assert.equal(existsSync(malformedOut), false);
    assert.equal(read(join(first, SOURCE)), firstSource);
    assert.equal(read(join(next, SOURCE)), nextSource);
  },
};
