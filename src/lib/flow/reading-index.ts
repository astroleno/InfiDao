import type { PassageRecord } from '@/types';
import { foldReading, readingText } from '@/lib/content/reading-forms';

// An immutable search view of the pinned core. Store each row at most once
// per glyph. User words, exclusions and results never enter this index.
// The view is only for narrowing; quotes and offsets use the original rows.
export function buildReadingIndex(corpus: PassageRecord[]) {
  const rows = corpus.filter(row => row.corpusVersion === 'guji-core-v1');
  const views = new Map(rows.map(row => [row, readingText(row.text)]));
  const view = (row: PassageRecord) => views.get(row) ?? readingText(row.text);
  const postings = new Map<string, number[]>();
  rows.forEach((row, i) => {
    const { text } = view(row);
    for (const glyph of text) {
      const hits = postings.get(glyph);
      if (!hits) postings.set(glyph, [i]);
      else if (hits[hits.length - 1] !== i) hits.push(i);
    }
  });

  const narrow = (key: string) => {
    let best: number[] | undefined;
    for (const glyph of key) {
      const hits = postings.get(glyph);
      if (!hits) return [];
      if (!best || hits.length < best.length) best = hits;
    }
    return best ?? [];
  };
  // One frequent image is never sufficient. Intersect independent
  // groups before checking proximity and disjointness in the passage.
  const cooccurrences = (groups: string[][]) => {
    if (groups.length < 2) return [];
    const seen = new Set<string>(), first = new Uint8Array(rows.length), matches = new Set<PassageRecord>();
    for (const [group, keys] of groups.entries()) {
      for (const spelling of keys) {
        const key = foldReading(spelling);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        for (const i of narrow(key)) {
          const row = rows[i]!;
          if (key.length > 1 && !view(row).text.includes(key)) continue;
          // The array is local to this lookup. Zero denotes an unseen row.
          if (!first[i]) first[i] = group + 1;
          else if (first[i] !== group + 1) matches.add(row);
        }
      }
    }
    return [...matches];
  };
  return { view, cooccurrences, frequency: (glyph: string) => postings.get(glyph)?.length ?? 0 };
}

export type ReadingIndex = ReturnType<typeof buildReadingIndex>;
