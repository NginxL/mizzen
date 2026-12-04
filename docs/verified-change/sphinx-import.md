# Sphinx import

Status: version 1, specified for 0.3.0 (`030-sphinx-import`, #1584, #1673, #1676, #1681). This note fixes the public
contract; the importer lives in `src/import/sphinx/` and is selected by `mizzen import sphinx`.

A Sphinx project is an ordinary folder of reStructuredText: `conf.py`, one root document, pages linked by toctrees,
and images beside them. The import reads that folder, maps every file, converts the Markdown Mizzen can express, and
reports everything it cannot carry at the source span where it is written. It never runs `conf.py`, never reads the
Sphinx build folder, and never guesses a page a toctree does not name.

## Terms

- **Source** is the folder the command is given. It is read-only: a preview writes nothing and `--out` writes only to a
  separate empty folder outside it.
- **Docname** is a page path relative to the source, without `.rst`; a toctree and a `:doc:` role name one.
- **Directive** is an RST block such as `.. note::` or `.. toctree::`. A **role** is an inline `:name:` mark.
- **Mapping** is one row per input file: its kind, destination, URL, or the reason it has none.
- **Accuracy** is the existing report: a converted block is `full`, a warning makes it `approximate`, and a file with no
  destination is `manual`.

## Version boundary

`SPHINX_IMPORT_VERSION` is `1`, defined in `src/import/sphinx/contract.ts` and asserted by the contract test. The import
rides on the existing importer contract (`src/import/contract.ts`) and on mapping record version 1
(`src/import/mapping.ts`); it adds no field to either. Additive directive or diagnostic coverage keeps version 1; a
change to the meaning of a file kind, a converted directive, or an existing diagnostic code bumps it. An unsupported
directive is never silently upgraded to a later version's behavior.

The importer is not a package subpath: the package exports only `.`, `./contracts`, `./reports`, and `./package.json`.
Its public interface is the command `mizzen import sphinx <dir> [--out <folder>]`, and its result is the mapping record
the command writes.

## Input

The command accepts one folder and reads:

| Path | Kind | Treatment |
| --- | --- | --- |
| `conf.py` | config | `project`, `root_doc`, and the older `master_doc` are read as literal strings; nothing is executed. |
| `_build/**` | unsupported | The Sphinx build folder is never read; it is reported with its reason. |
| `*.rst` | content | Converted to the same path ending in `.md`. |
| `*.md` | unsupported | Sphinx needs MyST to read Markdown; the file is reported, not guessed at. |
| every other file | asset | Copied unchanged to the same path. |

`root_doc` defaults to `index`; a missing root document is a warning and the import writes no navigation, because a
navigation over guessed pages would not be the source's.

Where an image directive names a file that does not exist in the source, the reference stays as written and the import
reports `import.asset-missing` at the directive. A URL-valued image is left alone.

## Conversion

The conversion is textual and deterministic. It covers the RST that Sphinx documentation actually uses:

| Source | Destination |
| --- | --- |
| `Title` over `====` | an ATX heading; adornment characters take levels in first-use order per page |
| paragraphs, bullet and enumerated lists, `::` literal blocks | Markdown equivalents; literal blocks become fenced code |
| ``` ``code`` ```, `**strong**`, `*emphasis*` | the same Markdown inline forms |
| `` `text <https://…>`_ `` | `[text](https://…)` |
| `:doc:`role`` | a site-root link to the mapped page, titled by the target page's heading |
| `.. note::`, `.. warning::`, `.. tip::`, `.. danger::` and their siblings | `:::note`, `:::warning`, `:::tip`, `:::danger`, with the directive argument as the title |
| `.. code-block:: lang` / `.. code::` | a fenced block in `lang` |
| `.. image::` | `![alt](target)`, with `:alt:`; without it the target is the alt, as docutils does |
| `.. figure::` | `:::figure{caption="…"}` around the image; the body is the caption |
| `.. toctree::` | a Markdown link list in place, plus the generated `_data/navigation.yml` |

Admonition names map to the four callouts Mizzen renders: `note`, `seealso`, and `admonition` to `note`; `tip` and
`hint` to `tip`; `warning`, `caution`, `attention`, and `important` to `warning`; `danger` and `error` to `danger`.

A toctree entry may be `docname`, `Title <docname>`, or `self`; `self` is a placement marker and becomes nothing.
`:maxdepth:`, `:titlesonly:`, and `:name:` are accepted, `:caption:` becomes a navigation group, and `:hidden:` keeps
the entries in the navigation without printing the inline list. A glob entry is refused rather than expanded, because
the expansion would invent an order the source did not write.

Anything else is **unsupported**: the directive's original lines are kept on the page inside a fenced `rst` block, and
a warning names the directive at its exact span. No unsupported content is dropped, and none is replaced by a guess.

## Diagnostics

Every finding carries the source path and a 1-based inclusive span. A warning leaves the content readable and makes
its block `approximate`; an error stops the import from writing.

| Code | Reported at | When |
| --- | --- | --- |
| `import.config-invalid` | `conf.py` line 1, or the invalid assignment | `conf.py` is missing or not readable as text |
| `import.master-doc` | the `root_doc`/`master_doc` assignment, else `conf.py:1` | the named root document is missing |
| `import.directive-unsupported` | the directive's first line through its last body line | the directive has no destination equivalent |
| `import.directive-option` | the option's line | a supported directive carries an option the import does not convert |
| `import.toctree-missing` | the entry's line and columns | an entry names no page in the source |
| `import.toctree-glob` | the entry's line and columns | an entry is a glob, which the import does not expand |
| `import.asset-missing` | the image directive's line | a local image is not in the source |
| `import.role-unsupported` | the role's columns | an inline role other than `:doc:` has no equivalent |
| `import.reference-unsupported` | the reference's columns | a named RST reference cannot be resolved |
| `import.substitution` | the substitution's columns | a `|name|` substitution is not resolved |

A warning is reported once per code and line, so one line with two unresolved references is one manual item, not two.
Unknown options are never applied silently; every one is named at its own line.

## Output

The command prints the existing report: the mapping per file, accuracy and coverage, then every manual item and the
counts. With `--out`, the generated project holds `mizzen.yml`, the converted pages, the copied assets, the generated
`_data/navigation.yml` when the toctree declares one, and `.mizzen-import.json` with the mapping, accuracy, and coverage.
Every page is `pretty`-URLed, so a destination `guide/setup.md` answers at `/guide/setup/`.

## Determinism

Input files are visited in code-point order, diagnostics are reported in conversion order, and the navigation keeps
the toctree's order. Two imports of one folder produce byte-identical output; no clock, environment value, absolute
path, or network read decides anything.

## Fixture and expected results

`test/fixtures/verified-change/sphinx-import/` is the representative source:

| Fixture | Expected |
| --- | --- |
| `conf.py` | title `Orbit`, root document `index`. |
| `index.rst` | heading, captioned toctree, note, image, and the unsupported `.. raw:: html` at lines 20–22. |
| `guide/setup.rst` | code block, warning admonition, and a `:doc:` link to `guide/advanced`. |
| `guide/advanced.rst` | figure with a caption, sharing `images/orbit.svg` through `../`. |
| `images/orbit.svg` | copied unchanged. |
| `README.md` | unsupported: Markdown needs MyST. |
| `expected.json` | the mapping, navigation, title, and the one positioned diagnostic. |

The contract is pinned by `test/sphinx-import-contract.test.ts` without calling the importer. Conversion, navigation,
and each diagnostic are covered by `test/import-sphinx/`. The installed case is `acc-030-sphinx-import` in
`test/verified-change/sphinx-import.test.ts`.

## Compiled evidence

`node --test test/verified-change/sphinx-import.test.ts` compiles the package with `tsconfig.build.json` into a
temporary folder, links the dependency and schema folders the built modules read, and runs the imported command there:
a preview of the checked-in fixture, the generated project, and a build of that project with the theme. The report
names the unsupported directive at `index.rst:20:1-22:38`, and the built page keeps the admonition, the image, the
figure caption, and the site-root `:doc:` link.

The case id is `acc-030-sphinx-import`. An absent or unexecuted case leaves the release scope entry unproven; this note
and the acceptance test are the ledger evidence until the case is registered in `release/scope.json` with the release
cut.
