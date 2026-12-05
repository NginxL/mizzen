import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AcceptanceCase } from "./cases.ts";

const fixture = new URL("../../test/fixtures/verified-change/asyncapi-reference/", import.meta.url);

export const asyncapiReference: AcceptanceCase = {
  id: "acc-030-asyncapi-reference",
  title: "Generate AsyncAPI reference pages with aligned JSON and positioned diagnostics for unresolved references",
  run({ dir, mizzen }) {
    const site = join(dir, "site");
    cpSync(fixture, site, { recursive: true });
    const read = (path: string): string => readFileSync(path, "utf8");
    const expected = JSON.parse(read(join(site, "expected.json")));
    const config = (source: string): void => {
      writeFileSync(join(site, "mizzen.yml"), `title: Orders\nurl: https://example.org\napiReference:\n  format: asyncapi\n  source: ${source}\n`);
    };
    const theme = join(dir, "theme");
    mkdirSync(join(theme, "src"), { recursive: true });
    mkdirSync(join(theme, "layouts"));
    writeFileSync(join(theme, "src/index.ts"), 'export const theme = { name: "asyncapi-test", folders: ["layouts"] };\n');
    writeFileSync(join(theme, "layouts/doc.ts"), 'export default (p: any) => `<html><body><h1>${p.page.title}</h1><script type="application/json" id="api-ref">${JSON.stringify(p.page.frontMatter.apiReference ?? null)}</script>${p.page.html}</body></html>`;\n');

    config("orders.yaml");
    const inputs = readdirSync(site).map((name) => [name, read(join(site, name))] as const);
    const surface = () => mizzen(["surface", site, "--json"], dir);
    const first = surface();
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.equal(surface().stdout, first.stdout);
    assert.deepEqual(readdirSync(dir), ["site", "theme"]);
    assert.deepEqual(readdirSync(site), inputs.map(([name]) => name));
    for (const [name, text] of inputs) assert.equal(read(join(site, name)), text);

    const report = JSON.parse(first.stdout);
    assert.deepEqual(report.source.asyncapi, expected.lock);
    assert.deepEqual(
      report.items.filter(({ area }: { area: string }) => area === "api").map(({ id }: { id: string }) => id),
      expected.surfaceIds,
    );

    const build = (folder: string): string => {
      const out = join(dir, folder);
      const result = mizzen(["build", site, "--out", out, "--theme", theme], dir);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      return out;
    };
    const out = build("out");
    const repeat = build("repeat");
    assert.equal(read(join(out, "reference/index.html")), read(join(repeat, "reference/index.html")));
    for (const opId of expected.operationIds) {
      const htmlPath = join(out, "reference", opId, "index.html");
      assert.ok(existsSync(htmlPath), `Missing built page for ${opId}`);
      const html = read(htmlPath);
      assert.equal(html, read(join(repeat, "reference", opId, "index.html")));
      const match = html.match(/<script type="application\/json" id="api-ref">(.*?)<\/script>/u);
      assert.ok(match, `Missing aligned apiReference JSON in ${opId}`);
      const apiRef = JSON.parse(match[1]!);
      assert.equal(apiRef.kind, "asyncapi-operation");
      assert.equal(apiRef.operation.id, opId);
      const pageJsonPath = join(out, "reference", opId, "index.json");
      assert.ok(existsSync(pageJsonPath), `Missing page JSON for ${opId}`);
      const pageJson = JSON.parse(read(pageJsonPath));
      assert.equal(pageJson.url, `/reference/${opId}/`);
    }

    config("unresolved.yaml");
    const invalid = surface();
    assert.equal(invalid.status, 1, `Expected failure for unresolved.yaml: ${invalid.stderr}${invalid.stdout}`);
    const finding = JSON.parse(invalid.stdout).findings.find(({ code }: { code: string }) => code === expected.unresolved.code);
    assert.ok(finding, `Missing ${expected.unresolved.code} finding`);
    assert.deepEqual(
      { code: finding.code, file: finding.pos.file, line: finding.pos.line, column: finding.pos.column },
      expected.unresolved,
    );

    const blocked = join(dir, "blocked");
    const invalidBuild = mizzen(["build", site, "--out", blocked, "--theme", theme], dir);
    assert.equal(invalidBuild.status, 1, `Invalid build should fail: ${invalidBuild.stderr}${invalidBuild.stdout}`);
    assert.equal(existsSync(join(blocked, "reference/index.html")), false);
    for (const [name, text] of inputs) if (name.endsWith(".yaml")) assert.equal(read(join(site, name)), text);
    return `${expected.operationIds.length} operations built; ${finding.code} at ${finding.pos.file}:${finding.pos.line}:${finding.pos.column}`;
  },
};
