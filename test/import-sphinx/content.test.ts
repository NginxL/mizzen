import assert from "node:assert/strict";
import { test } from "node:test";
import { convertSphinxPage, sphinxDestination, sphinxDocname, sphinxTitle, type SphinxTarget } from "../../src/import/sphinx/content.ts";

const TARGETS = new Map<string, SphinxTarget>([
  ["guide/setup", { docname: "guide/setup", destination: "guide/setup.md", title: "Install Orbit" }],
  ["guide/advanced", { docname: "guide/advanced", destination: "guide/advanced.md", title: "Advanced setup" }],
]);

const FILES = new Set(["images/a.png", "guide/images/b.png"]);

/** Converts one page against the small target map above. */
function convert(rst: string, source = "index.rst", files: ReadonlySet<string> = FILES) {
  return convertSphinxPage(rst, {
    source,
    destination: source.replace(/\.rst$/u, ".md"),
    files,
    targets: TARGETS,
  });
}

/** The findings as `[id, line, column, endLine, endColumn]`, so a span is compared exactly. */
function spans(page: ReturnType<typeof convert>) {
  return page.diagnostics.map((finding) => [
    finding.id,
    finding.pos?.line,
    finding.pos?.column,
    finding.pos?.endLine,
    finding.pos?.endColumn,
  ]);
}

test("docnames and destinations keep the source path and swap the suffix", () => {
  assert.equal(sphinxDocname("guide/setup.rst"), "guide/setup");
  assert.equal(sphinxDestination("guide/setup.rst"), "guide/setup.md");
  assert.equal(sphinxTitle("# no heading\n", "guide/my-page.rst"), "my page");
  assert.equal(sphinxTitle("Install Orbit\n=============\n", "x.rst"), "Install Orbit");
});

test("headings take levels in first-use order, and overline and transition forms are read", () => {
  const page = convert(`==========
Overlined
==========

Title
=====

Section
-------

---

Last
`);
  assert.equal(page.contents, "# Overlined\n\n# Title\n\n## Section\n\n---\n\nLast\n");
});

test("lists are normalized and a literal block becomes fenced code", () => {
  const page = convert(`* one
+ two

#. first
#. second

(3) third

Example::

   literal
   more

::

   bare
`);
  assert.match(page.contents, /^- one\n- two$/mu);
  assert.match(page.contents, /^1\. first\n1\. second$/mu);
  assert.match(page.contents, /^3\. third$/mu);
  assert.match(page.contents, /Example:\n\n?```\nliteral\nmore\n```/u);
  assert.match(page.contents, /```\nbare\n```/u);
  assert.deepEqual(page.diagnostics, []);
});

test("every Sphinx admonition becomes one of the four callouts", () => {
  const kinds: readonly (readonly [string, string])[] = [
    ["note", "note"],
    ["seealso", "note"],
    ["tip", "tip"],
    ["hint", "tip"],
    ["warning", "warning"],
    ["caution", "warning"],
    ["attention", "warning"],
    ["important", "warning"],
    ["danger", "danger"],
    ["error", "danger"],
  ];
  for (const [name, kind] of kinds) {
    const page = convert(`.. ${name}::\n\n   Because.\n`);
    assert.match(page.contents, new RegExp(`^:::${kind}$`, "mu"), name);
    assert.match(page.contents, /^Because\.$/mu, name);
    assert.match(page.contents, /^:::$/mu, name);
    assert.deepEqual(page.blocks.map((block) => [block.line, block.status]), [[1, "full"]], name);
  }
  assert.equal(convert(".. note:: Read this.\n").contents, ":::note\nRead this.\n:::\n");
  assert.match(convert(".. admonition:: Why\n\n   Because.\n").contents, /^:::note\{title="Why"\}$/mu);
});

test("a code block keeps its language, and an option with no equivalent is reported", () => {
  const page = convert(`.. code-block:: python
   :linenos:

   print("hi")

.. code:: text

   plain
`);
  assert.match(page.contents, /^```python\nprint\("hi"\)\n```$/mu);
  assert.match(page.contents, /^```text\nplain\n```$/mu);
  assert.deepEqual(spans(page), [["import.directive-option", 2, 4, 2, 12]]);
  assert.match(page.diagnostics[0]?.message ?? "", /`:linenos:`/u);
});

test("an image keeps its target and alt text, and a missing asset is reported at its directive", () => {
  const withAlt = convert(`.. image:: images/a.png
   :alt: Mark
`);
  assert.equal(withAlt.contents, "![Mark](images/a.png)\n");
  assert.deepEqual(withAlt.diagnostics, []);

  const nested = convert(".. image:: ../images/a.png\n", "guide/setup.rst");
  assert.equal(nested.contents, "![../images/a.png](../images/a.png)\n");
  assert.deepEqual(nested.diagnostics, []);

  const root = convert(".. image:: /images/a.png\n");
  assert.deepEqual(root.diagnostics, []);

  const remote = convert(".. image:: https://orbit.test/a.png\n");
  assert.deepEqual(remote.diagnostics, []);

  const missing = convert(".. image:: nope.png\n");
  assert.deepEqual(spans(missing), [["import.asset-missing", 1, 1, 1, 19]]);
  assert.equal(missing.contents, "![nope.png](nope.png)\n");

  const wide = convert(`.. image:: images/a.png
   :width: 10
`);
  assert.deepEqual(spans(wide), [["import.directive-option", 2, 4, 2, 13]]);
});

test("an image or figure with no target keeps its source instead of guessing", () => {
  const page = convert(".. image::\n");
  assert.equal(page.contents, "```rst\n.. image::\n```\n");
  assert.deepEqual(spans(page), [["import.directive-unsupported", 1, 1, 1, 10]]);
});

test("a figure carries its caption, and a figure without one stays an image", () => {
  const captioned = convert(`.. figure:: images/a.png
   :alt: Mark

   The mark.
`);
  assert.match(captioned.contents, /^:::figure\{caption="The mark\."\}$/mu);
  assert.match(captioned.contents, /^!\[Mark\]\(images\/a\.png\)$/mu);

  const plain = convert(".. figure:: images/a.png\n");
  assert.equal(plain.contents, ":::figure\n![images/a.png](images/a.png)\n:::\n");
});

test("a captioned toctree becomes a link list and keeps its entries in order", () => {
  const page = convert(`.. toctree::
   :maxdepth: 1
   :caption: Guide

   guide/setup
   Title <guide/advanced>
   self
`);
  assert.match(page.contents, /^\*\*Guide\*\*$/mu);
  assert.match(page.contents, /^- \[Install Orbit\]\(\/guide\/setup\/\)$/mu);
  assert.match(page.contents, /^- \[Title\]\(\/guide\/advanced\/\)$/mu);
  assert.deepEqual(page.diagnostics, []);
  assert.deepEqual(
    page.toctrees.map((tree) => [tree.line, tree.caption, tree.hidden, tree.entries.map((entry) => entry.docname)]),
    [[1, "Guide", false, ["guide/setup", "guide/advanced"]]],
  );
});

test("a hidden toctree keeps the navigation but prints no list", () => {
  const page = convert(`.. toctree::
   :hidden:

   guide/setup
`);
  assert.doesNotMatch(page.contents, /Install Orbit/u);
  assert.deepEqual(page.toctrees.map((tree) => tree.hidden), [true]);
  assert.deepEqual(page.toctrees[0]?.entries.map((entry) => entry.docname), ["guide/setup"]);
});

test("a glob and a missing page are refused at the entry's own span", () => {
  const page = convert(`.. toctree::

   guide/*
   guide/gone
`);
  assert.deepEqual(spans(page), [
    ["import.toctree-glob", 3, 4, 3, 10],
    ["import.toctree-missing", 4, 4, 4, 13],
  ]);
  assert.deepEqual(page.toctrees[0]?.entries, []);
});

test("an unsupported directive keeps its source and is reported at its whole span", () => {
  const page = convert(`.. raw:: html

   <b>hi</b>

.. versionadded:: 1.2
`);
  assert.equal(page.contents, "```rst\n.. raw:: html\n<b>hi</b>\n```\n\n```rst\n.. versionadded:: 1.2\n```\n");
  assert.deepEqual(spans(page), [
    ["import.directive-unsupported", 1, 1, 3, 12],
    ["import.directive-unsupported", 5, 1, 5, 21],
  ]);
  assert.match(page.diagnostics[0]?.message ?? "", /`raw`/u);
  assert.deepEqual(page.blocks, []);
});

test("a comment is not content, and an indented paragraph becomes a quote", () => {
  const page = convert(`.. A comment.
   Its body is skipped.

Quoted paragraph.

   continues here.
`);
  assert.doesNotMatch(page.contents, /comment/u);
  assert.match(page.contents, /^Quoted paragraph\.$/mu);
  assert.match(page.contents, /^> continues here\.$/mu);
});

test(":doc: roles become site links and other roles are reported, once per line", () => {
  const page = convert(`See :doc:\`Install <guide/setup>\` and :doc:\`guide/advanced\`.
:class:\`Widget\` and \`Orbit <https://orbit.test>\`_ and \`target\`_ and |name| and \`other\`_.
\`Space <https://orbit.test/a b>\`_ and \`<https://orbit.test>\`_.
`);
  assert.match(page.contents, /\[Install\]\(\/guide\/setup\/\)/u);
  assert.match(page.contents, /\[Advanced setup\]\(\/guide\/advanced\/\)/u);
  assert.match(page.contents, /\[Orbit\]\(https:\/\/orbit\.test\)/u);
  assert.match(page.contents, /`Widget`/u);
  assert.match(page.contents, /target and name and other/u);
  assert.match(page.contents, /\[Space\]\(<https:\/\/orbit\.test\/a b>\)/u);
  assert.match(page.contents, /\[https:\/\/orbit\.test\]\(https:\/\/orbit\.test\)/u);
  assert.deepEqual(
    page.diagnostics.map((finding) => finding.id),
    ["import.role-unsupported", "import.reference-unsupported", "import.substitution"],
  );
  assert.equal(page.diagnostics.filter((finding) => finding.id === "import.reference-unsupported").length, 1);
});

test("a toctree option with no equivalent is reported, and a literal marker with no block keeps the text", () => {
  const numbered = convert(".. toctree::\n   :numbered:\n\n   guide/setup\n");
  assert.deepEqual(spans(numbered), [["import.directive-option", 2, 4, 2, 13]]);
  assert.equal(convert("Text::\n").contents, "Text:\n");
});

test("an unresolved :doc: target keeps its text and reports the miss", () => {
  const page = convert("See :doc:`gone`.\n");
  assert.equal(page.contents, "See gone.\n");
  assert.deepEqual(spans(page), [["import.doc-missing", 1, 5, 1, 15]]);
});

test("conversion is deterministic", () => {
  const rst = "Title\n=====\n\n.. note::\n\n   Body.\n";
  assert.deepEqual(convert(rst), convert(rst));
});
