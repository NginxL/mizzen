# Jupyter notebook import

Status: version 1, specified for 0.3.0 (#1569, #1695, #1699, #1701, #1706). The public
contract version is `JUPYTER_IMPORT_VERSION` from `@velella/mizzen/contracts`. This uses the
existing CLI and migration record version 1, with an optional `generatedAssets` section.

```sh
mizzen import jupyter ./saved-notebooks
mizzen import jupyter ./saved-notebooks --out ./notebook-docs
mizzen build ./notebook-docs --theme ./theme
```

## Input and conversion

- The input is a directory of local `.ipynb` JSON files, including nested notebooks.
  Saved bytes are the source of truth. Mizzen does not start a kernel, execute a cell,
  refresh a result, read an external export, or download notebook resources during import.
  Checkpoint directories and other files have no migrated destination.
- Notebook format major 4 with a nonnegative integer minor is supported. The importer
  reads the known fields across minor versions. It requires `cells` to be an array and
  notebook `metadata` to be an object. Unknown cell and output types are skipped with a warning.
- Each notebook becomes a Markdown page beside its corresponding relative path; for example,
  `guides/orbit.ipynb` maps to `guides/orbit.md` and `/guides/orbit/`. `index.ipynb` maps to `/`.
  Relative links to other imported notebooks go through the standard migration link rewriter.
- Markdown source stays Markdown; code source is fenced and the fence grows to contain backticks
  in the sample. The source and text fields accept strings or arrays of strings joined in order.
  Review notebook Markdown as you would any authored Mizzen page; this feature sanitizes stored
  output, and does not sanitize author-written Markdown or its embedded HTML.
- The front matter carries `metadata.title` as `title` when it is a nonempty string, plus a
  `notebook` object with `nbformat`, `nbformatMinor`, a valid language identifier from
  `language_info.name` or `kernelspec.language`, and `kernel` from `kernelspec.name` when present.
  Other metadata, execution counts, cell IDs and presentation settings are not carried.
- Saved streams, tracebacks, and `text/plain` MIME entries render as escaped text. Stored
  PNG, JPEG, GIF and WebP entries must have canonical base64 (ignoring spaces, tabs and line
  breaks) and match their format's signature. Accepted bytes are written unchanged to
  `assets/notebooks/<sha256>.<extension>` and linked from their page. Identical assets share
  a file. Signature checks identify the format; they do not fully decode the image.
- Each saved MIME representation is considered in its recorded order. Other MIME types,
  including HTML, JavaScript, SVG and widget data, are discarded with warnings, even if the
  same bundle contains a supported alternative. Markdown attachments are not imported.

## Preview, output and diagnostics

The preview writes nothing. `--out` writes a separate empty project with `mizzen.yml`, pages,
images and `.mizzen-import.json`. The record retains the existing mappings, accuracy and
coverage; `generatedAssets`, when present, lists each distinct image's `destination` and `url`
in destination order. Content, findings and image names depend only on the saved local input.

| Code | Severity | Location and meaning |
| --- | --- | --- |
| `jupyter.no-notebooks` | error | The directory contains no importable notebook; no file position. |
| `jupyter.json` | error | The JSON reader stopped at an invalid token or escape; nesting beyond the reader's capacity points at the file start. |
| `jupyter.notebook` | error | The invalid top-level object, cells array or metadata object. |
| `jupyter.version` | error | The invalid major or minor field, or the notebook if the field is missing. |
| `jupyter.cell-type`, `jupyter.cell-source` | warning | The unsupported cell type or malformed source field, or the cell if missing. |
| `jupyter.attachments`, `jupyter.outputs` | warning | The unsupported attachments or invalid code output array, or the cell if missing. |
| `jupyter.output-type` | warning | The unsupported output type, or the output entry if missing. |
| `jupyter.output-mime`, `jupyter.output-invalid` | warning | The unsupported MIME member or invalid stored entry. |

File positions refer to the original JSON, with 1-based lines and columns. Findings use an
inclusive span internally; the CLI shows its start. An error exits `1` and prevents all
project writes. Warnings mark a migrated file approximate and can be gated with the common
`--fail-on-manual` and `--allow` options.

## Release evidence

`acc-030-jupyter-notebooks` is registered in `release/scope.json` and runs on the candidate
and published installed CLI. `test/verified-change/jupyter-notebooks.test.ts` runs that same
case against a temporary compiled installation. The versioned fixture and expected results
are under `test/fixtures/verified-change/jupyter-notebooks/`. The case builds `index.html`
with the saved PNG, checks the emitted image hash, checks that active MIME alternatives did
not render, verifies byte-identical imports and an untouched source, and refuses malformed
JSON without writing a project. The release summary records the observed paths and findings.
