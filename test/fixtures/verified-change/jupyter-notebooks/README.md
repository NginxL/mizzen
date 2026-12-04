# Jupyter notebook fixture

`source/index.ipynb` is an original notebook in the [Jupyter nbformat 4 file format](https://nbformat.readthedocs.io/en/latest/format_description.html).
It contains one Markdown cell, one code cell that would raise an exception if run, kernel and title metadata, a
saved stream, a one-pixel PNG, unsupported HTML and SVG representations, a malformed JPEG, and a plain-text fallback.
`invalid/malformed.ipynb` has an invalid JSON escape and must prevent any project from being written.
`expected.json` records the generated image and the source locations of the reported findings.
