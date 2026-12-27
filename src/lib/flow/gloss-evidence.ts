import type { PassageRecord } from '@/types';
import { linkedPassages } from './reading-links';
import { orderedDetail } from '@/lib/content/reading-words';
import { foldReading } from '@/lib/content/reading-forms';

// Modern clues can be separated in the gloss ("奏起乐") or appear in the
// opposite order in the original ("鹿鸣"). Index only local pairs, never
// across punctuation or between the classical and modern lines.
function nearbyPairs(text: string) {
  const pairs = new Set<string>();
  for (const [run] of text.matchAll(/\p{Script=Han}{2,}/gu)) {
    const chars = Array.from(run);
    for (const [i, left] of chars.entries()) {
      for (const right of chars.slice(i + 1, i + 4)) {
        if (left !== right) pairs.add(left + right);
      }
    }
  }
  return pairs;
}

const readings = Object.values(linkedPassages).map(([id, quote, meaning]) => ({
  id: 'rysxguji-' + id, quote, pairs: nearbyPairs(foldReading(quote + '。' + meaning)),
}));
const filler = new Set('之的得了是于在与有而不为以其所能让如何什么自己一个这种可以时候怎样我们你他人也就到从要来去中上下里对这那又会把才都很再没有看见');

// Use at most one comparison in the recall pool. Require two independent
// planned clues with distinct content words. A broad topic or a repeated
// variation of the same term is never enough.
export function glossEvidence(terms: string[], byId: ReadonlyMap<string, PassageRecord>, exclude: ReadonlySet<string>) {
  const clues = terms.slice(0, 8).flatMap(term => {
    term = foldReading(term.trim());
    if (orderedDetail(term)) return [];
    const chars = Array.from(term);
    if (chars.length < 2 || chars.length > 8 || !/^\p{Script=Han}+$/u.test(term)) return [];
    const pairs = chars.slice(1).flatMap((right, index) => {
      const left = chars[index]!;
      return filler.has(left) || filler.has(right) || left === right ? [] : [left + right, right + left];
    });
    return pairs.length ? [pairs] : [];
  });
  if (clues.length < 2) return;
  let result: PassageRecord | undefined;
  for (const { id, quote, pairs } of readings) {
    if (exclude.has(id)) continue;
    const matched = clues.map(group => group.find(pair => pairs.has(pair))).filter((pair): pair is string => !!pair);
    if (matched.length < 2 || !matched.some((pair, i) =>
      matched.slice(i + 1).some(other => [...pair].every(char => !other.includes(char))))) continue;
    const row = byId.get(id);
    if (!row || row.corpusVersion !== 'guji-core-v1' || !row.text.includes(quote)) continue;
    if (result && result !== row) return;
    result = row;
  }
  return result;
}
