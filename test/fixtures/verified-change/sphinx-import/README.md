# Sphinx import fixture

A small, self-contained Sphinx source for the `030-sphinx-import` epic. `source/` is the pinned, read-only project;
the files beside it are its expected results. It holds no credentials and needs no export service; everything is read
from this folder.

Format reference: [Sphinx documentation](https://www.sphinx-doc.org/en/master/),
[reStructuredText directives](https://www.sphinx-doc.org/en/master/usage/restructuredtext/directives.html), and
[toctree](https://www.sphinx-doc.org/en/master/usage/restructuredtext/directives.html#directive-toctree).

## Expected inventory

| Source | Kind | Destination | What it proves |
| --- | --- | --- | --- |
| `conf.py` | config | `mizzen.yml` | the project title and root document are read as strings, never executed |
| `index.rst` | content | `index.md` | the root page, a captioned toctree, an admonition, an image |
| `guide/setup.rst` | content | `guide/setup.md` | a code block, an admonition, and a `:doc:` link to a sibling page |
| `guide/advanced.rst` | content | `guide/advanced.md` | a figure with a caption and an image shared with the root page |
| `images/orbit.svg` | asset | `images/orbit.svg` | an image copied unchanged |

## Expected results

- Navigation: one `Guide` group naming `Install Orbit` and `Advanced setup`, in toctree order.
- Diagnostics: one warning, `import.directive-unsupported`, for the `raw` directive in `index.rst`, reported at its
  own span. Its source stays visible on the page instead of being dropped.
- Accuracy: `index.rst` is approximate at that line; every other page, the image, and the config are full.
- Two imports of the same folder write the same bytes, in the same order.

`expected.json` is the checked-in result the contract test pins and the importer test reproduces.
