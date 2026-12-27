import type { PassageRecord } from '@/types';
import type { ReadingIndex } from './reading-index';
import { foldReading } from '@/lib/content/reading-forms';
import { orderedDetail } from '@/lib/content/reading-words';

const { concreteTask } = require('../../../shared/content/text.cjs') as { concreteTask(query: string): boolean };
const grammar = new Set('的了和吗着在于为也有们过就要以他她它这那个很再不无子得一二三多没能上下东西自里问想给像比把将但却因才还该可去些如怎何什么从人时对我只应经让或被事意说到样太跟学找故句文写思表达出处原典描同你');
type Atom = { group: number; weight: number };

// A modern retelling often retains the objects in a story while changing
// the verbs or separating a compound. Look for their distinctive glyphs in
// a short span. Common characters and shared suffixes supply no evidence.
export function nearbyDetails(terms: string[], rank: ReadingIndex, exclude: ReadonlySet<string>, focus = '') {
  if (terms.length < 2 || concreteTask(terms.join(' '))) return [];
  const atoms = new Map<string, Atom>();
  const words = [...new Set(terms.slice(0, 8).map(t => foldReading(t.trim())))];
  for (const [group, word] of words.entries()) {
    if (!/^\p{Script=Han}{1,10}$/u.test(word) || orderedDetail(word) ||
        words.some(other => other !== word && other.includes(word))) continue;
    for (const glyph of new Set(word)) {
      if (grammar.has(glyph)) continue;
      const df = rank.frequency(glyph);
      if (!df || df > 800) continue;
      const weight = Math.min(8, Math.log2(6000 / df));
      const prior = atoms.get(glyph);
      atoms.set(glyph, { group: prior ? -1 : group, weight });
    }
  }
  const groups = new Map<number, string[]>();
  for (const [glyph, { group }] of atoms) if (group >= 0) {
    const list = groups.get(group) ?? [];
    list.push(glyph);
    groups.set(group, list);
  }
  if (groups.size < 2) return [];

  // Supplement an already anchored pair with one further concrete detail.
  // Focus alone never retrieves a row. Do not let it reintroduce a word
  // skipped for its polarity or direction, even as a single glyph.
  const planned = new Set(words.join(''));
  const extra = new Map<string, number>();
  for (const glyph of focus.slice(0, 100)) {
    if (planned.has(glyph) || grammar.has(glyph) || !/\p{Script=Han}/u.test(glyph)) continue;
    const count = rank.frequency(glyph);
    if (count && count <= 180) extra.set(glyph, Math.min(7, Math.log2(6000 / count)));
    if (extra.size === 10) break;
  }

  const results: { row: PassageRecord; score: number }[] = [];
  for (const row of rank.cooccurrences([...groups.values()])) {
    if (exclude.has(row.id) || row.corpusVersion !== 'guji-core-v1') continue;
    const { text } = rank.view(row);
    const hits: { at: number; glyph: string; atom: Atom }[] = [];
    for (const [glyph, atom] of atoms) {
      if (atom.group < 0) continue;
      for (let at = text.indexOf(glyph); at >= 0; at = text.indexOf(glyph, at + 1)) {
        hits.push({ at, glyph, atom });
      }
    }
    hits.sort((a, b) => a.at - b.at);
    let score = 0;
    for (const [i, first] of hits.entries()) {
      const found = new Set([first.atom.group]), distinct = new Set([first.glyph]);
      let weight = first.atom.weight;
      for (let j = i + 1; j < hits.length; j++) {
        const next = hits[j]!, span = next.at - first.at;
        if (span > 32) break;
        if (distinct.has(next.glyph)) continue;
        distinct.add(next.glyph);
        found.add(next.atom.group);
        weight += next.atom.weight;
        if (found.size < 2) continue;
        if (distinct.size === 2) {
          if (extra.size && span <= 16 && !/[。！？!?]/u.test(text.slice(first.at, next.at))) {
            const around = text.slice(Math.max(0, first.at - 6), first.at).split(/[。！？!?]/u).at(-1)! +
              text.slice(first.at, next.at + 7).split(/[。！？!?]/u)[0]!;
            for (const [glyph, plus] of extra) {
              if (around.includes(glyph) && weight + plus >= 15) score = Math.max(score, weight + plus / 2 - span / 10);
            }
          }
          continue;
        }
        const stops = text.slice(first.at, next.at).match(/[。！？!?]/gu)?.length ?? 0;
        if (stops > 1) continue;
        score = Math.max(score, weight + (found.size - 2) * 3 - Math.log2(1 + span / 4) - 2 * stops);
      }
    }
    if (score >= 10) results.push({ row, score });
  }
  return results.sort((a, b) => b.score - a.score || a.row.text.length - b.row.text.length);
}
