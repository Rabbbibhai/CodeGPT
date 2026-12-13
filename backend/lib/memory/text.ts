const STOP = new Set([
  "the", "and", "for", "you", "are", "can", "how", "why", "not", "but", "all", "any", "get", "use", "our",
  "out", "has", "was", "its", "let", "may", "new", "now", "one", "see", "way", "who", "did", "too", "his",
  "her", "own", "per", "yet", "that", "this", "with", "from", "have", "what", "when", "where", "which",
  "your", "about", "would", "could", "should", "there", "their", "them", "then", "than", "into", "some",
  "such", "only", "also", "just", "like", "make", "need", "want", "please", "write", "create", "does",
  "done", "will", "been", "being", "were", "here", "these", "those", "using", "used", "uses", "more",
  "most", "much", "very", "over", "after", "before", "because", "while", "show", "give", "tell",
]);

/** Lowercase search keywords used as tags and for retrieval. Keeps tech tokens like node.js or c#. */
export function keywords(text: string, max = 12): string[] {
  const seen = new Set<string>();
  for (const word of text.toLowerCase().split(/[^\p{L}\p{N}_.#+-]+/u)) {
    const token = word.replace(/^[.\-_]+|[.\-_]+$/g, "");
    if (token.length < 3 || token.length > 24 || STOP.has(token)) continue;
    seen.add(token);
    if (seen.size >= max) break;
  }
  return [...seen];
}

export function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

export function normalize(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}
