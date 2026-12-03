// acc-029-scale-reliability-1: the four corpus dimensions and their budgets are declared before a measurement, and a missing, mismatched, or over-budget run fails the check.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkCorpus,
  corpusTable,
  SCALE_CORPORA,
  type CorpusMeasurement,
} from "../../src/runtime/corpus.ts";

const small = SCALE_CORPORA[0]!;
const large = SCALE_CORPORA[1]!;

function measured(corpus = small, extra: Partial<CorpusMeasurement> = {}): CorpusMeasurement {
  return { id: corpus.id, dimensions: corpus.dimensions, cpuMs: corpus.budget.cpuMs, memoryMb: corpus.budget.memoryMb, ...extra };
}

test("every corpus records pages, blocks, repositories, sessions, and a positive budget", () => {
  assert.deepEqual(SCALE_CORPORA.map((corpus) => corpus.id), ["scale-small", "scale-large"]);
  for (const corpus of SCALE_CORPORA) {
    assert.ok(corpus.dimensions.pages > 0);
    assert.ok(corpus.dimensions.blocks >= corpus.dimensions.pages);
    assert.ok(corpus.dimensions.repositories > 0);
    assert.ok(corpus.dimensions.sessions > 0);
    assert.ok(corpus.budget.cpuMs > 0 && corpus.budget.memoryMb > 0);
  }
  assert.ok(large.dimensions.pages > small.dimensions.pages);
});

test("a measurement equal to its budget passes and the table names every number", () => {
  const check = checkCorpus([measured(small), measured(large)]);
  assert.deepEqual(check.problems, []);
  assert.deepEqual(check.rows.map((row) => row.ok), [true, true]);

  const table = corpusTable(check);
  assert.match(table, /\| scale-small \| 100 \| 300 \| 3 \| 4 \| 60000 \| 60000 \| 512 \| 512 \| ok \|/);
  assert.match(table, /\| scale-large \|/);
});

test("a missing measurement fails instead of passing silently", () => {
  const check = checkCorpus([measured(small)]);
  assert.deepEqual(check.problems.map((problem) => [problem.corpus, problem.code]), [["scale-large", "corpus.missing"]]);
  assert.match(check.problems[0]!.message, /scale-large/);
  assert.match(corpusTable(check), /missing/);
});

test("a measurement of another fixture is refused rather than compared", () => {
  const wrong = measured(small, { dimensions: { ...small.dimensions, blocks: small.dimensions.blocks + 1 } });
  const check = checkCorpus([wrong, measured(large)]);
  assert.deepEqual(check.problems.map((problem) => problem.code), ["corpus.dimensions"]);
  assert.match(check.problems[0]!.message, /blocks/);
});

test("exceeding CPU time or memory fails with the spent and budget values", () => {
  const cpu = checkCorpus([measured(small, { cpuMs: small.budget.cpuMs + 1 }), measured(large)]);
  assert.deepEqual(cpu.problems.map((problem) => problem.code), ["corpus.over-budget"]);
  assert.match(cpu.problems[0]!.message, /60001 ms of CPU/);
  assert.match(cpu.problems[0]!.message, /60000 ms/);

  const memory = checkCorpus([measured(small), measured(large, { memoryMb: large.budget.memoryMb + 1 })]);
  assert.deepEqual(memory.problems.map((problem) => problem.code), ["corpus.over-budget"]);
  assert.match(memory.problems[0]!.message, /8193 MB/);
  assert.match(corpusTable(memory), /\*\*over budget\*\*/);
});
