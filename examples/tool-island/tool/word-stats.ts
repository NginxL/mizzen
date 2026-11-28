import { splitWords } from "word-split";

/** Counts the words of the input that are not stop words, most frequent first. */
export default {
  contractVersion: 1,
  name: "word-stats",
  inputs: ["paste", "file", "url"],
  recordsSchema: "word-stats.schema.json",
  async run(input: any, context: any) {
    const stop = new Set<string>(JSON.parse(new TextDecoder().decode(await context.data("tool/stop-words.json"))));
    const text = input.kind === "paste" ? input.text : input.kind === "url" ? decodeURIComponent(input.value) : new TextDecoder().decode(input.bytes);
    const counts = new Map<string, number>();
    for (const word of splitWords(text)) {
      if (!stop.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    const records = [...counts].map(([word, count]) => ({ word, count })).sort((a, b) => b.count - a.count || (a.word < b.word ? -1 : 1));
    const csv = ["word,count", ...records.map((r) => `${r.word},${r.count}`)].join("\n") + "\n";
    return {
      status: records.length > 0 ? "ok" : "no-data",
      message: records.length > 0 ? `Counted ${records.length} distinct words.` : "No words found.",
      records,
      downloads: [{ name: "word-stats.csv", mediaType: "text/csv", bytes: new TextEncoder().encode(csv) }],
    };
  },
};
