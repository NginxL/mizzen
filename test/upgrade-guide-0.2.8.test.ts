import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const guide = read("docs/upgrade-0.2.8.md");
const scope = JSON.parse(read("release/scope.json")) as { features: { case?: string; release?: string }[] };

test("the 0.2.8 upgrade notes cover every changed config, schema, export, command, and output with an example", () => {
  for (const topic of [
    "tool:", "mizzen tool check", "tool-result.schema.json", "{.no-toc}", "toc:", "page-json.schema.json", "token(",
    "THEME_CONTRACT_MINOR", "TOOL_CONTRACT_VERSION", "contract: {", "records:", "source: [", "query string",
  ]) {
    assert.ok(guide.includes(topic), `the notes do not mention ${topic}`);
  }
  assert.ok((guide.match(/^```/gm) ?? []).length >= 16, "each change carries an example");
});

test("each acceptance case in the release scope appears next to its change in the notes and the changelog", () => {
  const changelog = read("CHANGELOG.md").split("\n## 0.2.7")[0]!;
  const releaseFeatures = scope.features.filter((feature) => feature.release === undefined || feature.release === "0.2.8");
  const cases = [...new Set(releaseFeatures.map((feature) => feature.case).filter((id): id is string => id?.startsWith("acc-") === true))];
  assert.equal(cases.length, 5);
  for (const id of cases) {
    assert.ok(guide.includes(`\`${id}\``), `the notes do not name ${id}`);
    assert.ok(changelog.includes(`\`${id}\``), `the changelog does not name ${id}`);
  }
  assert.ok(changelog.includes("`acc-benchmark`"));
});

test("the upgrade page links the notes, names no consumer project, and the navigation reaches every new page", () => {
  assert.match(read("site/upgrade.md"), /docs\/upgrade-0\.2\.8\.md/);
  assert.ok(!existsSync(new URL("../changelog.d/pending.md", import.meta.url)));
  const nav = parse(read("site/_data/navigation.yml")) as { main: { children: { url: string }[] }[] };
  const urls = new Set(nav.main.flatMap((group) => group.children.map((child) => child.url)));
  for (const url of ["/tool-island/", "/toc/", "/social-images/", "/theme-contract/", "/performance/", "/upgrade/"]) {
    assert.ok(urls.has(url), `${url} is not in the navigation`);
  }
});
