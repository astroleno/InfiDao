// Use the same quotation marks for validation and for the reader's in-text
// signposts. Do not reconstruct evidence from a paraphrase or a fuzzy hit.
export function citedPhrases(note: string) {
  return Array.from(note.matchAll(/「([^「」\n]+)」|“([^“”\n]+)”/gu),
    m => (m[1] ?? m[2])!);
}

export function supportedCitations(note: string, sources: readonly string[]) {
  const phrases = citedPhrases(note);
  // A truncated or unmatched quotation is not a citation we can check.
  if ((note.match(/[「」“”]/gu)?.length ?? 0) !== phrases.length * 2) return false;
  return phrases.every(phrase => sources.some(text => text.includes(phrase)));
}

export function citedWords(note: string) {
  return citedPhrases(note).filter(word => /^\p{Script=Han}{1,16}$/u.test(word))
    .sort((a, b) => b.length - a.length);
}
