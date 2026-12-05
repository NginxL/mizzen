import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AcceptanceCase } from "./cases.ts";

const fixture = new URL("../../test/fixtures/verified-change/typedoc-reference/", import.meta.url);

export const typedocReference: AcceptanceCase = {
  id: "acc-030-typedoc-reference",
  title: "Import TypeDoc symbols, signatures, inheritance, source spans, and trace signature diffs",
  run({ dir, mizzen }) {
    const site = join(dir, "site");
    cpSync(fixture, site, { recursive: true });
    const read = (path: string): string => readFileSync(path, "utf8");
    const expected = JSON.parse(read(join(site, "expected.json")));
    const config = (source: string, baseline?: string): void => {
      writeFileSync(
        join(site, "mizzen.yml"),
        `title: Codec\nurl: https://example.org\napiReference:\n  format: typedoc\n  source: ${source}\n${baseline === undefined ? "" : `  baseline: ${baseline}\n`}`,
      );
    };
    const theme = join(dir, "theme");
    mkdirSync(join(theme, "src"), { recursive: true });
    mkdirSync(join(theme, "layouts"));
    writeFileSync(join(theme, "src/index.ts"), 'export const theme = { name: "typedoc-test", folders: ["layouts"] };\n');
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

    const beforeReport = JSON.parse(first.stdout);
    assert.deepEqual(
      beforeReport.items.filter(({ id }: { id: string }) => id.startsWith("symbol:typedoc:")).map(({ id }: { id: string }) => id),
      expected.beforeOrderedIds,
    );
    assert.equal(
      beforeReport.items.find(({ id }: { id: string }) => id === "symbol:typedoc:function:codec.encode(string)")?.stability,
      "deprecated",
    );
    assert.ok(beforeReport.findings.some(({ code, message }: { code: string; message: string }) => code === "typedoc.unsupported" && message === expected.unsupported));
    assert.ok(beforeReport.findings.some(({ code, message }: { code: string; message: string }) => code === "typedoc.link" && message === expected.unresolvedLink));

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

    const beforeOut = build("before");
    const beforeIndex = read(join(beforeOut, "reference/index.html"));
    const oldEncode = referenceLink(beforeIndex, "codec.encode(string)");
    const jsonCodec = referenceLink(beforeIndex, "codec.JsonCodec");
    const codecIface = referenceLink(beforeIndex, "codec.Codec");
    const jsonCodecHtml = read(join(beforeOut, jsonCodec, "index.html"));
    assert.ok(jsonCodecHtml.includes("class codec.JsonCodec implements Codec"));
    assert.equal(referenceLink(jsonCodecHtml, "Codec"), codecIface);
    assert.ok(jsonCodecHtml.includes("MissingHelper (unresolved)"));

    const reportPath = join(dir, "baseline.json");
    writeFileSync(reportPath, first.stdout);
    config("after.json", "before.json");
    const second = surface("--baseline", reportPath);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    const { report, comparison } = JSON.parse(second.stdout);
    assert.deepEqual(
      report.items.filter(({ id }: { id: string }) => id.startsWith("symbol:typedoc:")).map(({ id }: { id: string }) => id),
      expected.afterOrderedIds,
    );
    assert.deepEqual(
      comparison.changes.map(({ id, area, change }: { id: string; area: string; change: string }) => ({ id, area, change })),
      expected.changes,
    );

    const afterOut = build("after");
    const afterIndex = read(join(afterOut, "reference/index.html"));
    assert.match(afterIndex, /codec\.encode\(string\)<\/a> \(removed\)/u);
    assert.equal(referenceLink(afterIndex, "codec.encode(string)"), oldEncode);
    const newEncode = referenceLink(afterIndex, "codec.encode(string,string)");
    assert.notEqual(oldEncode, newEncode);
    const newEncodeHtml = read(join(afterOut, newEncode, "index.html"));
    assert.ok(newEncodeHtml.includes("function codec.encode(input: string, encoding: string): string"));
    assert.ok(newEncodeHtml.includes(expected.sourceSpan));
    assert.equal(read(join(build("repeat"), "reference/index.html")), afterIndex);

    config("invalid.json");
    const invalid = surface();
    assert.equal(invalid.status, 1, `Invalid format: ${invalid.stderr}${invalid.stdout}`);
    const { code, pos } = JSON.parse(invalid.stdout).findings.find(({ code }: { code: string }) => code.startsWith("typedoc."));
    assert.deepEqual({ code, line: pos.line, column: pos.column }, expected.invalid);
    const blocked = join(dir, "blocked");
    const invalidBuild = mizzen(["build", site, "--out", blocked, "--theme", theme], dir);
    assert.equal(invalidBuild.status, 1, `Invalid build: ${invalidBuild.stderr}${invalidBuild.stdout}`);
    assert.equal(existsSync(join(blocked, "reference/index.html")), false);
    for (const [name, text] of inputs) if (name.endsWith(".json")) assert.equal(read(join(site, name)), text);
    return `signature diff (${oldEncode} -> ${newEncode}) at ${expected.sourceSpan}; typedoc.link + ${code} at invalid.json:${pos.line}:${pos.column}`;
  },
};
