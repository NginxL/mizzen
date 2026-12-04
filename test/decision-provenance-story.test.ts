/**
 * #1640: the Decision Provenance Story builds the supersession chain, keeps a removed source as an explicit missing
 * step, publishes each predecessor's source sections and the semantic diff that replaced it, and filters private text
 * and a withheld record out of both formats. Ordering is by date and id, so a reversed input gives the same bytes.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { DecisionProvenanceStep, DecisionProvenanceStory } from "../src/contracts/decision-provenance.ts";
import type { DecisionRecord } from "../src/contracts/decisions.ts";
import { DECISION_PROVENANCE_VERSION } from "../src/contracts/version.ts";
import {
  createDecisionProvenanceStory,
  decisionProvenanceStoryHtml,
  decisionProvenanceStoryJson,
} from "../src/decisions/provenance.ts";
import { parseDecision } from "../src/decisions/parse.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/decision-provenance-story/", import.meta.url));

interface Case {
  readonly id: string;
  readonly decision: string;
  readonly records: readonly string[];
  readonly story?: string;
  readonly html?: string;
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as { readonly cases: readonly Case[] };

/** Reads one fixture record. */
function fixture(file: string): DecisionRecord {
  const parsed = parseDecision(readFileSync(join(DIR, file), "utf8"), { file });
  assert.deepEqual(parsed.diagnostics, [], file);
  assert.ok(parsed.record, file);
  return parsed.record;
}

/** Builds one record from front matter and a body; the record must parse. */
function record(front: string, body = ""): DecisionRecord {
  const parsed = parseDecision(`---\n${front}\n---\n\n${body}`, { file: "ADR.md" });
  assert.deepEqual(parsed.diagnostics, [], JSON.stringify(parsed.diagnostics));
  assert.ok(parsed.record);
  return parsed.record;
}

/** The simplest record with one decision section. */
function simple(id: string, extra: string = "", decision = `Do ${id}.`): DecisionRecord {
  return record(
    `id: ${id}\ntitle: ${id}\nstatus: accepted\ndate: 2025-01-01\nsource: https://example.test/${id}\n${extra}`,
    `## Decision\n\n${decision}\n`,
  );
}

/** The chain case from the fixture, with every record parsed. */
function chainCase(): Case {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "chain");
  assert.ok(entry !== undefined);
  return entry;
}

/** The story the chain case builds. */
function chainStory(): DecisionProvenanceStory {
  const entry = chainCase();
  const result = createDecisionProvenanceStory({ version: 1, decision: entry.decision, records: entry.records.map(fixture) });
  assert.deepEqual(result.problems, []);
  assert.ok(result.story);
  return result.story;
}

/** A step by id, requiring it to exist. */
function step(story: DecisionProvenanceStory, id: string): DecisionProvenanceStep {
  const found = story.steps.find((candidate) => candidate.id === id);
  assert.ok(found, id);
  return found;
}

const codes = (problems: readonly { readonly code: string }[]): readonly string[] => [...new Set(problems.map((problem) => problem.code))].sort();

test("the chain case matches the checked-in JSON and HTML bytes", () => {
  const entry = chainCase();
  assert.ok(entry.story !== undefined && entry.html !== undefined);
  const story = chainStory();
  assert.equal(story.version, DECISION_PROVENANCE_VERSION);
  assert.equal(story.format, "mizzen-decision-provenance-story");
  assert.equal(story.complete, true);
  assert.deepEqual(story.steps.map((item) => item.id), ["ADR-0001", "ADR-0002", "ADR-0003"]);
  assert.deepEqual(story.gaps, []);
  assert.equal(decisionProvenanceStoryJson(story), readFileSync(join(DIR, entry.story), "utf8"));
  assert.equal(decisionProvenanceStoryHtml(story), readFileSync(join(DIR, entry.html), "utf8"));

  const second = step(story, "ADR-0002");
  assert.equal(second.comparedTo, "ADR-0001");
  assert.equal(second.title, "Use Redis for the cache");
  assert.deepEqual(second.supersedes, ["ADR-0001"]);
  assert.deepEqual(second.supersededBy, ["ADR-0003"]);
  assert.deepEqual([...new Set(second.diff.map((diff) => diff.field))], ["context", "decision", "rationale", "alternative", "link", "evidence"]);
  assert.ok(second.diff.some((diff) => diff.field === "alternative" && diff.kind === "added" && diff.name === "Sticky sessions"));
  assert.ok(second.sections.some((section) => section.name === "rationale" && section.text.includes("Workers shared no memory")));
  assert.equal(step(story, "ADR-0001").comparedTo, undefined);
  assert.deepEqual(step(story, "ADR-0001").diff, []);
});

test("a removed predecessor is an explicit missing step, not a shorter history", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "missing");
  assert.ok(entry?.story !== undefined);
  const result = createDecisionProvenanceStory({ version: 1, decision: entry.decision, records: entry.records.map(fixture) });
  assert.deepEqual(result.problems, []);
  assert.ok(result.story);
  const story = result.story;
  assert.equal(story.complete, false);
  assert.deepEqual(story.steps.map((item) => item.id), ["ADR-0001", "ADR-0002", "ADR-0003"]);
  assert.equal(step(story, "ADR-0001").state, "missing");
  assert.deepEqual(step(story, "ADR-0001").sections, []);
  assert.equal(step(story, "ADR-0002").comparedTo, undefined);
  assert.deepEqual(step(story, "ADR-0002").diff, []);
  assert.deepEqual(story.gaps.map((gap) => gap.id), ["ADR-0001"]);
  assert.deepEqual(codes(story.gaps), ["decision-provenance.missing"]);
  assert.equal(story.gaps[0]?.pos?.file, "records/ADR-0002.md", "the gap points at the record that named the missing id");
  assert.equal(decisionProvenanceStoryJson(story), readFileSync(join(DIR, entry.story), "utf8"));
  assert.match(decisionProvenanceStoryHtml(story), /No decision record with this id is present/u);
});

test("a private source is redacted and a withheld record publishes no title or text", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "private");
  assert.ok(entry?.story !== undefined);
  const result = createDecisionProvenanceStory({ version: 1, decision: entry.decision, records: entry.records.map(fixture) });
  assert.ok(result.story);
  const story = result.story;
  assert.equal(story.complete, false);
  assert.equal(story.withheld, 1);
  const privateStep = step(story, "ADR-0004");
  assert.equal(privateStep.redacted, true);
  assert.equal(privateStep.source, "[source withheld]");
  assert.ok(privateStep.sections.every((section) => section.text === "[text withheld]"));
  assert.ok(privateStep.diff.every((diff) => diff.after !== "private-reason-44"));
  const withheld = step(story, "ADR-0005");
  assert.equal(withheld.state, "withheld");
  assert.equal(withheld.title, undefined);
  assert.deepEqual(withheld.sections, []);
  assert.deepEqual(withheld.supersededBy, []);
  assert.deepEqual(story.gaps.map((gap) => gap.code), ["decision-provenance.withheld"]);
  const text = decisionProvenanceStoryJson(story);
  const html = decisionProvenanceStoryHtml(story);
  assert.equal(text, readFileSync(join(DIR, entry.story), "utf8"));
  for (const secret of ["private-reason-44", "staff/rfc", "Only the staff team"]) {
    assert.equal(text.includes(secret), false, `${secret} is absent from JSON`);
    assert.equal(html.includes(secret), false, `${secret} is absent from HTML`);
  }
  assert.match(html, /This decision record is withheld from this caller/u);
});

test("reversing the records gives the same story bytes and the same oldest-first timeline", () => {
  const entry = chainCase();
  const forward = decisionProvenanceStoryJson(chainStory());
  const reversed = createDecisionProvenanceStory({ version: 1, decision: entry.decision, records: [...entry.records].reverse().map(fixture) });
  assert.ok(reversed.story);
  assert.equal(decisionProvenanceStoryJson(reversed.story), forward);
  assert.deepEqual(reversed.story.steps.map((item) => item.id), ["ADR-0001", "ADR-0002", "ADR-0003"]);
});

test("the diff reports added, removed, and changed text, alternatives, links, evidence, and status", () => {
  const before = record(
    `id: OLD\ntitle: Old\nstatus: accepted\ndate: 2025-01-01\nsource: https://example.test/old\npages: [guide/a.md]\ncommits: [aaa]\npublic: true`,
    [
      "## Context",
      "",
      "Old context.",
      "",
      "## Decision",
      "",
      "Old decision.",
      "",
      "## Rationale",
      "",
      "Old rationale.",
      "",
      "## Alternatives",
      "",
      "- **Keep** — rejected because the old reason.",
    ].join("\n"),
  );
  const after = record(
    `id: NEW\ntitle: New\nstatus: superseded\ndate: 2025-02-01\nsource: https://example.test/new\nsupersedes: [OLD]\npages: [guide/a.md, guide/b.md]\ncommits: [bbb]\npublic: true`,
    [
      "## Decision",
      "",
      "New decision.",
      "",
      "## Rationale",
      "",
      "New rationale.",
      "",
      "## Alternatives",
      "",
      "- **Keep** — rejected because the new reason.",
      "- **Drop**",
    ].join("\n"),
  );
  const result = createDecisionProvenanceStory({ version: 1, decision: "NEW", records: [before, after] });
  assert.ok(result.story);
  const newStep = step(result.story, "NEW");
  assert.equal(newStep.comparedTo, "OLD");
  const changed = (field: string, kind: string, name?: string): boolean =>
    newStep.diff.some((diff) => diff.field === field && diff.kind === kind && (name === undefined || diff.name === name));
  assert.ok(changed("status", "changed"));
  assert.ok(changed("context", "removed"));
  assert.ok(changed("decision", "changed"));
  assert.ok(changed("rationale", "changed"));
  assert.ok(changed("alternative", "changed", "Keep"));
  assert.ok(changed("alternative", "added", "Drop"));
  assert.ok(changed("link", "added", "page:guide/b.md"));
  assert.ok(changed("evidence", "removed", "commit:aaa"));
  assert.ok(changed("evidence", "added", "commit:bbb"));
  assert.equal(newStep.diff.some((diff) => diff.field === "context" && diff.after !== undefined), false);

  const noContext = record(`id: OLD\ntitle: Old\nstatus: accepted\ndate: 2025-01-01\nsource: https://example.test/old\npublic: true`, "## Decision\n\nSame decision.\n");
  const withContext = record(`id: NEW\ntitle: New\nstatus: accepted\ndate: 2025-02-01\nsource: https://example.test/new\nsupersedes: [OLD]\npublic: true`, "## Context\n\nNew context.\n\n## Decision\n\nSame decision.\n");
  const added = createDecisionProvenanceStory({ version: 1, decision: "NEW", records: [noContext, withContext] });
  assert.ok(added.story);
  assert.ok(step(added.story, "NEW").diff.some((diff) => diff.field === "context" && diff.kind === "added"));
});

test("a link resolution and an evidence status change are diffed, and an unchanged document has no diff", () => {
  const before = simple("OLD", "pages: [guide/a.md]\ncommits: [aaa]");
  const after = simple("NEW", "supersedes: [OLD]\npages: [guide/a.md]\ncommits: [aaa]");
  const resolved = (record: DecisionRecord, value: boolean): DecisionRecord => ({
    ...record,
    links: record.links.map((link) => ({ ...link, resolved: value })),
    evidence: record.evidence.map((entry) => ({ ...entry, status: value ? "resolved" : "unknown" })),
  });
  const changed = createDecisionProvenanceStory({ version: 1, decision: "NEW", records: [resolved(before, true), resolved(after, false)] });
  assert.ok(changed.story);
  const diff = step(changed.story, "NEW").diff;
  assert.ok(diff.some((entry) => entry.field === "link" && entry.kind === "changed" && entry.name === "page:guide/a.md"));
  assert.ok(diff.some((entry) => entry.field === "evidence" && entry.kind === "changed" && entry.name === "commit:aaa"));

  const unchanged = createDecisionProvenanceStory({ version: 1, decision: "NEW", records: [before, after] });
  assert.ok(unchanged.story);
  assert.deepEqual(step(unchanged.story, "NEW").diff, []);
  assert.match(decisionProvenanceStoryHtml(unchanged.story), /No semantic change/u);
});

test("a step with no readable predecessor has no diff, and a missing predecessor is not invented", () => {
  const alone = simple("ALONE");
  const aloneStory = createDecisionProvenanceStory({ version: 1, decision: "ALONE", records: [alone] });
  assert.ok(aloneStory.story);
  assert.equal(step(aloneStory.story, "ALONE").comparedTo, undefined);
  assert.deepEqual(step(aloneStory.story, "ALONE").diff, []);
  assert.ok(decisionProvenanceStoryHtml(aloneStory.story).includes('<article class="step present"'));

  const orphan = simple("ORPHAN", "supersedes: [GONE]");
  const orphanStory = createDecisionProvenanceStory({ version: 1, decision: "ORPHAN", records: [orphan] });
  assert.ok(orphanStory.story);
  assert.deepEqual(orphanStory.story.steps.map((item) => `${item.id}:${item.state}`), ["GONE:missing", "ORPHAN:present"]);
  assert.equal(step(orphanStory.story, "ORPHAN").comparedTo, undefined);
  assert.deepEqual(step(orphanStory.story, "ORPHAN").diff, []);

  const hidden = record(`id: HIDDEN\ntitle: Hidden\nstatus: accepted\ndate: 2025-01-01\nsource: https://example.test/h\naudience: [staff]`, "## Decision\n\nHidden.\n");
  const afterHidden = simple("AFTER", "supersedes: [HIDDEN]");
  const hiddenStory = createDecisionProvenanceStory({ version: 1, decision: "AFTER", records: [hidden, afterHidden] });
  assert.ok(hiddenStory.story);
  assert.equal(step(hiddenStory.story, "AFTER").comparedTo, undefined);
  assert.equal(step(hiddenStory.story, "HIDDEN").state, "withheld");
});

test("a missing starting decision and a withheld starting decision are explicit states without a position", () => {
  const missing = createDecisionProvenanceStory({ version: 1, decision: "ABSENT", records: [] });
  assert.ok(missing.story);
  assert.deepEqual(missing.story.steps.map((item) => `${item.id}:${item.state}`), ["ABSENT:missing"]);
  assert.equal(missing.story.gaps[0]?.pos, undefined);

  const staff = record(`id: STAFF\ntitle: Staff\nstatus: accepted\ndate: 2025-01-01\nsource: https://example.test/s\naudience: [staff]`, "## Decision\n\nStaff.\n");
  const withheld = createDecisionProvenanceStory({ version: 1, decision: "STAFF", records: [staff] });
  assert.ok(withheld.story);
  assert.deepEqual(withheld.story.steps.map((item) => `${item.id}:${item.state}`), ["STAFF:withheld"]);
  assert.equal(withheld.story.withheld, 1);
  assert.equal(withheld.story.gaps[0]?.pos, undefined);

  const allowed = createDecisionProvenanceStory({ version: 1, decision: "STAFF", records: [staff], allow: ["staff"] });
  assert.ok(allowed.story);
  assert.equal(step(allowed.story, "STAFF").state, "present");
  assert.equal(step(allowed.story, "STAFF").title, "Staff");
});

test("the input diagnostics are stable, positioned, and refuse only a malformed shape", () => {
  const base = { version: 1, decision: "A", records: [simple("A")] } as const;
  assert.deepEqual(codes(createDecisionProvenanceStory(null as never).problems), ["decision-provenance.version"]);
  assert.deepEqual(codes(createDecisionProvenanceStory({ ...base, version: 2 } as never).problems), ["decision-provenance.version"]);
  assert.deepEqual(codes(createDecisionProvenanceStory({ ...base, extra: true } as never).problems), ["decision-provenance.unknown-key"]);
  assert.deepEqual(codes(createDecisionProvenanceStory({ ...base, decision: "  " }).problems), ["decision-provenance.decision"]);
  assert.deepEqual(codes(createDecisionProvenanceStory({ ...base, records: "A" } as never).problems), ["decision-provenance.records"]);
  assert.deepEqual(codes(createDecisionProvenanceStory({ ...base, allow: [1] } as never).problems), ["decision-provenance.records"]);

  const empty = createDecisionProvenanceStory({ ...base, records: [{ id: "" }] } as never);
  assert.deepEqual(codes(empty.problems), ["decision-provenance.record"]);
  assert.equal(empty.problems[0]?.pos, undefined);
  const noSpan = createDecisionProvenanceStory({ ...base, records: [{ id: "" }] } as never);
  assert.equal(noSpan.problems[0]?.pos, undefined);

  const first = simple("DUP");
  const second = { ...simple("DUP"), span: { file: "second.md", line: 3, column: 1, endLine: 3, endColumn: 5 } };
  const duplicate = createDecisionProvenanceStory({ ...base, records: [first, second] });
  assert.deepEqual(codes(duplicate.problems), ["decision-provenance.duplicate-record"]);
  assert.equal(duplicate.problems[0]?.pos?.file, "second.md");

  const cycleA = simple("A", "supersedes: [B]");
  const cycleB = simple("B", "supersedes: [A]");
  const cycle = createDecisionProvenanceStory({ version: 1, decision: "A", records: [cycleA, cycleB] });
  assert.deepEqual(codes(cycle.problems), ["decision-provenance.cycle"]);
  assert.ok(cycle.problems[0]?.message.includes("A -> B"));
  assert.equal(cycle.story, undefined);
});
