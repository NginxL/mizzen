// Writes the org-pages fixture site: three page shapes an organisation's site needs, from invented data.
//
//   dashboard       one `_data` object with nested arrays shown with `::data-table`, a stale band derived from each run's
//                   date (a count of days from the as-of date, so a past date is negative), and numbers never measured
//   lookup          800 advisory records read from two registry-style files (a nested `rules` array each), with record
//                   pages, `.html` aliases, search filters, one expanded page per ecosystem, and a `/lookup.html` redirect
//   progress board  one state file read as three collections (repositories, owners, summary), a list grouped by owner,
//                   and day counts computed against the as-of date
//
// Every name and number is made up. Nothing reads the clock or an unseeded random source, and the site holds no theme
// markup: the layouts come from whatever theme the build is given. The file imports only `node:` builtins, so the
// release acceptance case can run it from a checkout.
//
// Usage: node fixtures/org-pages/generate.ts <dir>
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** How many advisory records the lookup holds, split over the two registry files. */
export const ADVISORIES = 800;

const ECOSYSTEMS = ["npm", "pypi", "crates", "maven"] as const;
const EVENTS = ["install", "publish", "update", "remove"] as const;
const SEVERITIES = ["low", "medium", "high", "critical"] as const;
const WORDS = ["parser", "cache", "loader", "router", "client", "codec", "queue", "scheduler", "resolver", "writer"];

/** mulberry32: a tiny seeded generator, so the records never change between runs. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The date `offset` days after 2025-06-01, as `YYYY-MM-DD`, computed without a clock. */
function day(offset: number): string {
  return new Date(Date.UTC(2025, 5, 1 + offset)).toISOString().slice(0, 10);
}

const pad = (n: number): string => String(n).padStart(4, "0");
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** The advisories of one registry file; `from` is the first sequence number it holds. */
function registry(name: string, from: number, count: number, random: () => number): string {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  const rules = Array.from({ length: count }, (_, i) => {
    const id = `adv-${pad(from + i)}`;
    const ecosystem = pick(ECOSYSTEMS);
    return {
      id,
      ecosystem,
      event: pick(EVENTS),
      severity: pick(SEVERITIES),
      package: `${pick(WORDS)}-${pick(WORDS)}-${from + i}`,
      summary: `A ${pick(WORDS)} step ${pick(["trusts", "skips", "repeats", "hides"])} a check on ${ecosystem} packages.`,
      reviewed: day(Math.floor(random() * 240)),
      aliases: [`/rules/${id}.html`],
    };
  });
  return json({ registry: name, rules });
}

/** The dashboard's own data: nested arrays, and some numbers that were never measured. */
function dashboard(): string {
  return json({
    runDate: "2026-02-20",
    sections: {
      build: [
        { id: "linux", seconds: 312, warnings: 4 },
        { id: "macos", seconds: 355, warnings: 0 },
        { id: "windows", seconds: null, warnings: null },
      ],
      lint: [
        { id: "docs", errors: 0, files: 41 },
        { id: "data", errors: 2, files: 9 },
      ],
    },
    runs: [
      { id: "run-a", ran: "2026-02-19", passed: 212, coverage: 91.5 },
      { id: "run-b", ran: "2026-02-02", passed: 208, coverage: 90.1 },
      { id: "run-c", ran: "2025-12-15", passed: 190 },
    ],
  });
}

/** The progress board's state file: three tables of one object. */
function state(): string {
  return json({
    generated: "2026-02-20",
    repositories: [
      { id: "atlas", owner: "platform", status: "active", updated: "2026-02-18", open: 12 },
      { id: "beacon", owner: "platform", status: "active", updated: "2026-01-04", open: 3 },
      { id: "compass", owner: "data", status: "paused", updated: "2025-11-30", open: 0 },
      { id: "drift", owner: "data", status: "active", updated: "2026-02-10", open: 7 },
      { id: "ember", owner: "docs", status: "active", updated: "2026-02-19", open: 1 },
    ],
    owners: [
      { id: "platform", name: "Platform team", lead: "Dana Rivers" },
      { id: "data", name: "Data team", lead: "Sam Okafor" },
      { id: "docs", name: "Docs team", lead: "Lee Tanaka" },
    ],
    summary: {
      active: { count: 4, label: "Active repositories" },
      paused: { count: 1, label: "Paused repositories" },
    },
  });
}

const CONFIG = `title: Org pages
description: A dashboard, a lookup, and a progress board built from invented data.
lang: en
url: https://example.com
redirects:
  /lookup.html: /rules/
collections:
  runs:
    source: _data/dashboard.json
    records: runs
    template: _templates/run.md
    permalink: /runs/{id}/
    dates: [ran]
    referenceDate: dashboard.runDate
    derived:
      stale:
        field: ran
        bands:
          - { below: -45, value: stale }
          - { below: -14, value: aging }
          - { value: fresh }
  rules:
    source: [_data/registry/npm.json, _data/registry/more.json]
    records: rules
    template: _templates/rule.md
    permalink: /rules/{id}/
    aliases: aliases
    dates: [reviewed]
    search:
      meta: [ecosystem, severity]
      filters: [ecosystem, event, severity]
    seo:
      lastmod: reviewed
  repositories:
    source: _data/state.json
    records: repositories
    template: _templates/repository.md
    permalink: /repositories/{id}/
    dates: [updated]
    derived:
      idle: { field: updated, kind: days-since }
  owners:
    source: _data/state.json
    records: owners
  summary:
    source: _data/state.json
    records: summary
`;

/** Every file of the site as [relative path, contents], sorted by path. */
export function generate(seed = 1): Array<[string, string]> {
  const random = seeded(seed);
  const half = ADVISORIES / 2;
  const files: Array<[string, string]> = [
    ["mizzen.yml", CONFIG],
    ["_data/dashboard.json", dashboard()],
    ["_data/state.json", state()],
    ["_data/registry/npm.json", registry("registry-a", 1, half, random)],
    ["_data/registry/more.json", registry("registry-b", half + 1, half, random)],
    ["_templates/repository.md", `---\ntitle: "{id}"\n---\n# :field[id]\n\nOwner: :field[owner]. Last update: :field[updated]. Idle days: :field[idle].\n`],
    ["_templates/run.md", `---\ntitle: "Run {id}"\n---\n# Run :field[id]\n\nRan on :field[ran]. Passed: :field[passed].\n\nBand: :field[stale].\n`],
    [
      "_templates/rule.md",
      `---\ntitle: "{id}: {package}"\ndescription: "{id}: {summary}"\n---\n# :field[id]\n\n:field[summary]\n\nEcosystem: :field[ecosystem]. Event: :field[event]. Severity: :field[severity]. Reviewed: :field[reviewed].\n`,
    ],
    ["index.md", `---\ntitle: Org pages\n---\n# Org pages\n\n- [Dashboard](/dashboard/)\n- [Advisories](/rules/)\n- [Progress board](/board/)\n`],
    [
      "dashboard.md",
      `---\ntitle: Dashboard\n---\n# Dashboard\n\n## Build\n\n::data-table{from=dashboard.sections.build columns=id,seconds,warnings}\n\n## Lint\n\n::data-table{from=dashboard.sections.lint columns=id,errors,files}\n\n## Runs\n\n::data-table{from=runs columns=id,ran,passed,coverage sort=ran}\n`,
    ],
    [
      "rules.md",
      `---\ntitle: Advisories\nlist:\n  collection: rules\n  sort: [id]\n  perPage: 100\n  fields: [id, ecosystem, event, severity, package]\n  expand:\n    field: ecosystem\n    permalink: "/rules/ecosystem/{value|slug}/"\n    title: "{value} advisories"\n---\n# Advisories\n`,
    ],
    [
      "board.md",
      `---\ntitle: Progress board\n---\n# Progress board\n\nGenerated :data[state.generated].\n\n::data-table{from=summary columns=id,count,label}\n\n::data-table{from=owners columns=id,name,lead}\n\n## By owner\n\n::data-table{from=repositories columns=id,owner,status,updated,open sort=owner}\n`,
    ],
    [
      "repositories.md",
      `---\ntitle: Repositories\nlist:\n  collection: repositories\n  group: { field: owner, order: key }\n  sort: [id]\n  fields: [id, owner, status, updated]\n---\n# Repositories\n`,
    ],
  ];
  return files.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

/** Writes the site under `dir`. */
export function write(dir: string, seed = 1): void {
  for (const [path, text] of generate(seed)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (out === undefined) {
    process.stderr.write("usage: node fixtures/org-pages/generate.ts <dir>\n");
    process.exit(2);
  }
  write(resolve(out));
}
