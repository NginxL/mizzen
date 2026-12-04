/**
 * The Sphinx import contract. A source is read as data: `conf.py` is parsed as text, never executed, and the import
 * reads only the named folder. Version 1 owns the file kinds, directive names, diagnostic codes, and the shape of the
 * mapping record this note fixes; a change to what one of them means bumps the version.
 */

/** The Sphinx import contract this build reads and writes. */
export const SPHINX_IMPORT_VERSION = 1;

/** The format name on a reported Sphinx import result. */
export const SPHINX_IMPORT_FORMAT = "mizzen-sphinx-import";
