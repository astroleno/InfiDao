import type { PassageRecord } from '@/types';
import { foldReading } from '@/lib/content/reading-forms';

// An immutable search view of the pinned core. Store each row at most once
// per glyph. User words, exclusions and results never enter this index.
// The view is only for narrowing; quotes and offsets use the original rows.
export function buildReadingIndex(corpus: PassageRecord[]) {
  const rows = corpus.filter(row => row.corpusVersion === 'guji-core-v1');
  const texts = rows.map(row => foldReading(row.text));
  const postings = new Map<string, number[]>();
  texts.forEach((text, i) => {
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
    const seen = new Set<string>(), first = new Map<number, number>(), matches = new Set<PassageRecord>();
    for (const [group, keys] of groups.entries()) {
      for (const spelling of keys) {
        const key = foldReading(spelling);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        for (const i of narrow(key)) {
          if (!texts[i]!.includes(key)) continue;
          const prior = first.get(i);
          if (prior === undefined) first.set(i, group);
          else if (prior !== group) matches.add(rows[i]!);
        }
      }
    }
    return [...matches];
  };
  return { cooccurrences, frequency: (glyph: string) => postings.get(glyph)?.length ?? 0 };
}

export type ReadingIndex = ReturnType<typeof buildReadingIndex>;
