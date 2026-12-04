import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AcceptanceCase } from "./cases.ts";

const fixture = new URL("../../test/fixtures/verified-change/rustdoc-reference/", import.meta.url);

export const rustdocReference: AcceptanceCase = {
  id: "acc-030-rustdoc-reference",
  title: "Import two locked rustdoc snapshots and preserve the removed item's reference URL",
  run({ dir, mizzen }) {
    const site = join(dir, "site");
    cpSync(fixture, site, { recursive: true });
    const read = (path: string): string => readFileSync(path, "utf8");
    const expected = JSON.parse(read(join(site, "expected.json")));
    const config = (source: string, baseline?: string): void => {
      writeFileSync(join(site, "mizzen.yml"), `title: Widget\nurl: https://example.org\napiReference:\n  format: rustdoc\n  source: ${source}\n${baseline === undefined ? "" : `  baseline: ${baseline}\n`}`);
    };
    const theme = join(dir, "theme");
    mkdirSync(join(theme, "src"), { recursive: true });
    mkdirSync(join(theme, "layouts"));
    writeFileSync(join(theme, "src/index.ts"), 'export const theme = { name: "rustdoc-test", folders: ["layouts"] };\n');
    writeFileSync(join(theme, "layouts/doc.ts"), 'export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n');

    config("before.json");
    const inputs = readdirSync(site).map((name) => [name, read(join(site, name))] as const);
    const surface = (...args: string[]) => mizzen(["surface", site, "--json", ...args], dir);
    const first = surface();
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.equal(surface().stdout, first.stdout);
    assert.deepEqual(readdirSync(dir), ["site", "theme"]);
    assert.deepEqual(readdirSync(site), inputs.map(([name]) => name));
    for (const [name, text] of inputs) assert.equal(read(join(site, name)), text);

    const build = (folder: string): string => {
      const out = join(dir, folder);
      const result = mizzen(["build", site, "--out", out, "--theme", theme], dir);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      return out;
    };
    const referenceLink = (html: string, label: string): string => {
      for (const match of html.matchAll(/href="(\/reference\/[a-f0-9]+\/)"[^>]*>([^<]+)<\/a>/gu)) {
        if (match[2] === label) return match[1]!;
      }
      throw new Error(`Missing reference link: ${label}`);
    };
    const before = build("before");
    const beforeIndex = read(join(before, "reference/index.html"));
    const legacy = referenceLink(beforeIndex, "widget::io::legacy");
    const io = referenceLink(beforeIndex, "widget::io");
    const reader = referenceLink(beforeIndex, "widget::io::Read");
    assert.equal(referenceLink(read(join(before, io, "index.html")), "legacy"), legacy);

    const reportPath = join(dir, "baseline.json");
    writeFileSync(reportPath, first.stdout);
    config("after.json", "before.json");
    const second = surface("--baseline", reportPath);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    const { report, comparison } = JSON.parse(second.stdout);
    assert.deepEqual(report.source.rustdoc, expected.lock);
    assert.deepEqual(report.items.filter(({ id }: { id: string }) => id.startsWith("symbol:rustdoc:")).map(({ id }: { id: string }) => id), expected.orderedIds);
    assert.deepEqual(comparison.changes.map(({ id, area, change }: { id: string; area: string; change: string }) => ({ id, area, change })), expected.changes);
    assert.ok(report.findings.some(({ code, message }: { code: string; message: string }) => code === "rustdoc.unsupported" && message === expected.unsupported));

    const after = build("after");
    const afterIndex = read(join(after, "reference/index.html"));
    assert.match(afterIndex, /widget::io::legacy<\/a> \(removed\)/u);
    assert.equal(referenceLink(afterIndex, "widget::io::legacy"), legacy);
    assert.equal(referenceLink(afterIndex, "widget::io"), io);
    assert.equal(referenceLink(read(join(after, io, "index.html")), "Read"), reader);
    assert.ok(read(join(after, legacy, "index.html")).includes(expected.removedText));
    assert.equal(read(join(build("repeat"), "reference/index.html")), afterIndex);

    const different = JSON.parse(read(join(site, "after.json")));
    different.features = ["alloc"];
    writeFileSync(join(site, "different.json"), JSON.stringify(different));
    config("different.json");
    const mismatch = surface("--baseline", reportPath);
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /same crate, target and enabled features/u);
    config("different.json", "before.json");
    const incompatible = mizzen(["check", site, "--theme", theme], dir);
    assert.equal(incompatible.status, 1, `Incompatible reference baseline: ${incompatible.stderr}${incompatible.stdout}`);
    assert.match(`${incompatible.stdout}${incompatible.stderr}`, /rustdoc\.baseline/u);

    config("invalid.json");
    const invalid = surface();
    assert.equal(invalid.status, 1, `Invalid format: ${invalid.stderr}${invalid.stdout}`);
    const { code, pos } = JSON.parse(invalid.stdout).findings.find(({ code }: { code: string }) => code.startsWith("rustdoc."));
    assert.deepEqual({ code, line: pos.line, column: pos.column }, expected.invalid);
    const blocked = join(dir, "blocked");
    const invalidBuild = mizzen(["build", site, "--out", blocked, "--theme", theme], dir);
    assert.equal(invalidBuild.status, 1, `Invalid build: ${invalidBuild.stderr}${invalidBuild.stdout}`);
    assert.equal(existsSync(join(blocked, "reference/index.html")), false);
    for (const [name, text] of inputs) if (name.endsWith(".json")) assert.equal(read(join(site, name)), text);
    return `${expected.changes[0].id} removed at its original reference URL; ${code} at invalid.json:${pos.line}:${pos.column}`;
  },
};
