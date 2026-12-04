import assert from "node:assert/strict";
import { test } from "node:test";
import { readDocsifyConfigurationOf } from "../src/import/docsify/config.ts";

/** A shell with the given `window.$docsify` value. */
function shell(config: string): string {
  return `<script>window.$docsify = ${config}</script>\n`;
}

test("the shell parser reads the supported keys, aliases, and plugins with their lines", () => {
  const result = readDocsifyConfigurationOf(
    "index.html",
    shell(`{
  name: 'Docs',
  homepage: 'home.md',
  loadSidebar: 'summary.md',
  coverpage: false,
  loadNavbar: true,
  routerMode: 'history',
  basePath: '/docs/',
  alias: { '/old': '/new' },
  plugins: [Search(), 'copy-code'],
  themeColor: '#fff'
}`),
  );
  const config = result.config;
  assert.ok(config);
  assert.equal(config.name, "Docs");
  assert.equal(config.homepage, "home.md");
  assert.equal(config.sidebar, "summary.md");
  assert.equal(config.coverpage, undefined);
  assert.equal(config.navbar, "_navbar.md");
  assert.equal(config.routerMode, "history");
  assert.deepEqual(config.aliases, [{ from: "/old", to: "/new", line: 9 }]);
  assert.deepEqual(config.plugins, [
    { name: "Search", line: 10 },
    { name: "copy-code", line: 10 },
  ]);
  assert.deepEqual(
    config.settings.map((setting) => [setting.key, setting.state]),
    [
      ["name", "supported"],
      ["homepage", "supported"],
      ["loadSidebar", "supported"],
      ["coverpage", "supported"],
      ["loadNavbar", "supported"],
      ["routerMode", "supported"],
      ["basePath", "supported"],
      ["alias", "supported"],
      ["plugins", "unsupported"],
      ["themeColor", "unsupported"],
    ],
  );
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.pos?.line]),
    [
      ["docsify.setting", 10],
      ["docsify.plugin", 10],
      ["docsify.plugin", 10],
      ["docsify.setting", 11],
    ],
  );
});

test("a shell without the Docsify object is an error", () => {
  const result = readDocsifyConfigurationOf("index.html", "<html></html>\n");
  assert.equal(result.config, undefined);
  assert.deepEqual(result.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.file, finding.pos?.line]), [
    ["docsify.config-missing", "error", "index.html", 1],
  ]);
});

test("a malformed object is an error at the token that could not be read", () => {
  for (const text of [shell("{ name 'Docs' }"), shell("{ 1: 'x' }")]) {
    const result = readDocsifyConfigurationOf("index.html", text);
    assert.equal(result.config, undefined);
    assert.equal(result.diagnostics[0]?.id, "docsify.config-invalid");
    assert.equal(result.diagnostics[0]?.severity, "error");
  }
});

test("a configured file outside the source is an error and loads nothing", () => {
  const result = readDocsifyConfigurationOf("index.html", shell("{ loadSidebar: '../hidden.md', homepage: 3 }"));
  assert.ok(result.config);
  assert.equal(result.config.sidebar, undefined);
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.line]),
    [
      ["docsify.config-path", "error", 1],
      ["docsify.setting", "warning", 1],
    ],
  );
});

test("an alias that is not a plain route pair is reported and kept out", () => {
  const result = readDocsifyConfigurationOf(
    "index.html",
    shell(`{
  alias: {
    '/regex/(.*)': '/new',
    'missing-slash': '/new',
    '/nan': 4,
    '/ok': '/new'
  }
}`),
  );
  assert.ok(result.config);
  assert.deepEqual(result.config.aliases, [{ from: "/ok", to: "/new", line: 6 }]);
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.pos?.line]),
    [
      ["docsify.alias", 3],
      ["docsify.alias", 4],
      ["docsify.alias", 5],
    ],
  );
  const flat = readDocsifyConfigurationOf("index.html", shell("{ alias: ['/old', '/new'] }"));
  assert.deepEqual(flat.diagnostics.map((finding) => [finding.id, finding.pos?.line]), [["docsify.alias", 1]]);
});

test("an unknown router mode falls back to hash with its line", () => {
  const result = readDocsifyConfigurationOf("index.html", shell("{ routerMode: 'memory' }"));
  assert.ok(result.config);
  assert.equal(result.config.routerMode, "hash");
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.pos?.line]),
    [
      ["docsify.setting", 1],
      ["docsify.setting", 1],
    ],
  );
  const notString = readDocsifyConfigurationOf("index.html", shell("{ routerMode: 1 }"));
  assert.equal(notString.config?.routerMode, "hash");
});

test("a plugin script is reported at its line and named from its URL", () => {
  const result = readDocsifyConfigurationOf(
    "index.html",
    `<html>\n<body>\n<script src="https://cdn.jsdelivr.net/npm/docsify/lib/plugins/zoom-image.min.js"></script>\n<script src="https://cdn.jsdelivr.net/npm/docsify-themeable/dist/js/docsify-themeable.min.js"></script>\n<script src="/app.js"></script>\n<script>window.$docsify = {}</script>\n</body>\n</html>\n`,
  );
  assert.ok(result.config);
  assert.deepEqual(result.config.plugins, [
    { name: "zoom-image", line: 3 },
    { name: "themeable", line: 4 },
  ]);
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.pos?.line]),
    [
      ["docsify.plugin", 3],
      ["docsify.plugin", 4],
    ],
  );
});

test("a key whose value does not match its kind is reported and left out", () => {
  const result = readDocsifyConfigurationOf(
    "index.html",
    shell("{ name: 4, homepage: 5, loadNavbar: [], coverpage: {}, plugins: { search: true } }"),
  );
  assert.ok(result.config);
  assert.equal(result.config.name, undefined);
  assert.equal(result.config.homepage, "README.md");
  assert.equal(result.config.navbar, undefined);
  assert.equal(result.config.coverpage, undefined);
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.severity]),
    [
      ["docsify.setting", "warning"],
      ["docsify.setting", "warning"],
      ["docsify.config-path", "warning"],
      ["docsify.setting", "warning"],
      ["docsify.config-path", "warning"],
      ["docsify.setting", "warning"],
      ["docsify.setting", "warning"],
    ],
  );
});
