import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AcceptanceCase } from "./cases.ts";

const fixture = new URL("../../test/fixtures/verified-change/javadoc-reference/", import.meta.url);

export const javadocReference: AcceptanceCase = {
  id: "acc-030-javadoc-reference",
  title: "Import Javadoc packages, classes, overloaded methods, common tags, and symbol links",
  run({ dir, mizzen }) {
    const site = join(dir, "site");
    cpSync(fixture, site, { recursive: true });
    const read = (path: string): string => readFileSync(path, "utf8");
    const expected = JSON.parse(read(join(site, "expected.json")));
    const config = (source: string): void => {
      writeFileSync(join(site, "mizzen.yml"), `title: Codec\nurl: https://example.org\napiReference:\n  format: javadoc\n  source: ${source}\n`);
    };
    const theme = join(dir, "theme");
    mkdirSync(join(theme, "src"), { recursive: true });
    mkdirSync(join(theme, "layouts"));
    writeFileSync(join(theme, "src/index.ts"), 'export const theme = { name: "javadoc-test", folders: ["layouts"] };\n');
    writeFileSync(join(theme, "layouts/doc.ts"), 'export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n');

    config("snapshot.json");
    const inputs = readdirSync(site).map((name) => [name, read(join(site, name))] as const);
    const surface = () => mizzen(["surface", site, "--json"], dir);
    const first = surface();
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.equal(surface().stdout, first.stdout);
    assert.deepEqual(readdirSync(dir), ["site", "theme"]);
    assert.deepEqual(readdirSync(site), inputs.map(([name]) => name));
    for (const [name, text] of inputs) assert.equal(read(join(site, name)), text);

    const report = JSON.parse(first.stdout);
    assert.deepEqual(
      report.items.filter(({ id }: { id: string }) => id.startsWith("symbol:javadoc:")).map(({ id }: { id: string }) => id),
      expected.orderedIds,
    );
    assert.ok(report.findings.some(({ code, message }: { code: string; message: string }) => code === "javadoc.unsupported" && message === expected.unsupported));
    assert.ok(report.findings.some(({ code, message }: { code: string; message: string }) => code === "javadoc.link" && message === expected.unresolvedLink));
    assert.equal(
      report.items.find(({ id }: { id: string }) => id === "symbol:javadoc:method:com.example.codec.Codec#encode(byte[])")?.stability,
      "deprecated",
    );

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

    const built = build("out");
    const indexHtml = read(join(built, "reference/index.html"));
    const encodeBytes = referenceLink(indexHtml, "com.example.codec.Codec#encode(byte[])");
    const encodeString = referenceLink(indexHtml, "com.example.codec.Codec#encode(java.lang.String)");
    const codecClass = referenceLink(indexHtml, "com.example.codec.Codec");
    assert.notEqual(encodeBytes, encodeString);
    assert.ok(read(join(built, encodeBytes, "index.html")).includes("public static byte[] encode(byte[] input)"));
    assert.ok(read(join(built, encodeString, "index.html")).includes("public static String encode(String input)"));
    const codecHtml = read(join(built, codecClass, "index.html"));
    assert.equal(referenceLink(codecHtml, "encode(String)"), encodeString);
    assert.ok(codecHtml.includes("MissingHelper (unresolved)"));
    assert.equal(read(join(build("repeat"), "reference/index.html")), indexHtml);

    config("invalid.json");
    const invalid = surface();
    assert.equal(invalid.status, 1, `Invalid format: ${invalid.stderr}${invalid.stdout}`);
    const { code, pos } = JSON.parse(invalid.stdout).findings.find(({ code }: { code: string }) => code.startsWith("javadoc."));
    assert.deepEqual({ code, line: pos.line, column: pos.column }, expected.invalid);
    const blocked = join(dir, "blocked");
    const invalidBuild = mizzen(["build", site, "--out", blocked, "--theme", theme], dir);
    assert.equal(invalidBuild.status, 1, `Invalid build: ${invalidBuild.stderr}${invalidBuild.stdout}`);
    assert.equal(existsSync(join(blocked, "reference/index.html")), false);
    for (const [name, text] of inputs) if (name.endsWith(".json")) assert.equal(read(join(site, name)), text);
    return `overloads distinct (${encodeBytes} != ${encodeString}); javadoc.link + ${code} at invalid.json:${pos.line}:${pos.column}`;
  },
};
