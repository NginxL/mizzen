/** Splits text into lowercase words. */
export function splitWords(text) {
  return text.toLowerCase().split(/[^\p{L}\p{N}']+/u).filter((word) => word.length > 0);
}
