/**
 * The Docsify import contract. A source is read as data: `index.html` is scanned, never executed, and the import reads
 * only the named folder. Version 1 owns the shell keys, route rules, sidebar directives, diagnostic codes, and the shape
 * of the mapping record this note fixes; a change to what one of them means bumps the version.
 */
export { DOCSIFY_IMPORT_VERSION } from "../../contracts/index.ts";

/** The format name on a reported Docsify import result. */
export const DOCSIFY_IMPORT_FORMAT = "mizzen-docsify-import";
