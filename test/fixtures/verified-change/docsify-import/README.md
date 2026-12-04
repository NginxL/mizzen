# Docsify import fixture

A representative Docsify source for `acc-030-docsify-import`.

`source/` is an ordinary Docsify site: `index.html` writes the shell configuration, `README.md` is the home page, the
cover and sidebar live beside it, `guide/` holds a folder home and two pages, and `_media/` holds an image. It
deliberately includes the constructs the import cannot carry: a plugin array and a plugin script, an alias that is not a
plain route, a Vue interpolation and a Vue directive, a Docsify ignore marker, a hash route with no page, a sidebar link
with no page, a folder-level sidebar, and an HTML page.

`expected.json` is the checked-in result the importer must reproduce: its version and format, the generated
`mizzen.yml`, the generated navigation lists, the mapping of every input file, and every positioned diagnostic.
