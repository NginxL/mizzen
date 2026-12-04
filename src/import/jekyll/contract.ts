/**
 * The Jekyll import contract. A source is read as data: `_config.yml` is parsed as YAML, never executed, and the
 * import reads only the named folder. Version 1 owns the file kinds, permalink styles and placeholders, diagnostic
 * codes, and the shape of the mapping record this note fixes; a change to what one of them means bumps the version.
 */

/** The Jekyll import contract this build reads and writes. */
export const JEKYLL_IMPORT_VERSION = 1;

/** The format name on a reported Jekyll import result. */
export const JEKYLL_IMPORT_FORMAT = "mizzen-jekyll-import";
