import type { PassageRecord } from '@/types';
import { foldReading } from '@/lib/content/reading-forms';
import { orderedDetail, literalDetail, readingWords } from '@/lib/content/reading-words';
import { coreRoots } from '@/lib/content/core-roots';
import type { ReadingIndex } from './reading-index';

const { concreteTask } = require('../../../shared/content/text.cjs') as { concreteTask(input: string): boolean };

// Consume the longest known sense first. In particular the characters of
// an alias are not additional evidence for the same sense.
const senses = new Map(coreRoots.flatMap(([words, roots]) => words.split(' ').map(word => [word, roots] as const)));
const tokens = new RegExp([...senses.keys()].sort((a, b) => b.length - a.length).join('|') + '|\\p{Script=Han}', 'gu');
const filler = new Set('的了和吗着在于为也有们过就要以他她它这那个很再不无子得一二三多没能上下东西自里问想给像比把将但却因才还该可去些如怎何什么从人时对我只应经让或被事意说到样太跟找故句文写思表达出处原典描同你第读想古怕往别停看见中向每起拿带门知长送回次每几越互稀老随便完前后本既直叫便故事');
const negative = /不|没|未|无|勿|莫|别再|并非|难以/u;
const concrete = (glyph: string) => !!literalDetail(glyph);
type Root = { owner: number; bit: number; weight: number; known: boolean };
type Hit = Root & { at: number };

// Match independent planned *terms* even when the classical passage uses
// only one character for each. An extra detail from the focus may refine
// their rank but can never bring a passage into the intersection.
export function nearbyRoots(terms: string[], index: ReadingIndex, exclude: ReadonlySet<string>, focus = '') {
  if (terms.length < 2 || concreteTask(terms.join(' ') + ' ' + focus)) return [];
  const words = [...new Set(terms.slice(0, 8).map(t => foldReading(t.trim().normalize('NFKC')).slice(0, 20)))];
  const groups: string[][] = [], roots = new Map<string, Root>();
  let concepts = 0, knownCount = 0;
  const ordered: string[][] = [];
  const add = (text: string, owner: number) => {
    for (const [word] of text.matchAll(tokens)) {
      if (concepts >= (owner ? 16 : 24)) break;
      const family = senses.get(word);
      if (!family && filler.has(word)) continue;
      const known = !!family || concrete(word);
      const glyphs = family ?? word;
      // If another term has already supplied a synonym, the two cannot
      // give independent votes, even for two different forms in a row.
      if (Array.from(glyphs).some(g => roots.has(g))) continue;
      let bit = 0;
      for (const glyph of glyphs) {
        const df = index.frequency(glyph);
        if (!df || df > (known ? 1500 : owner ? 350 : 120)) continue;
        if (!bit) bit = 1 << concepts++;
        const weight = Math.min(8, Math.log2(12000 / df)) * (owner ? 1 : 0.55) * (known ? 1 : 0.65);
        roots.set(glyph, { owner, bit, weight, known });
        if (owner) groups[owner - 1]!.push(glyph);
      }
      if (bit && known && owner) knownCount++;
    }
  };
  for (const word of words) {
    if (orderedDetail(word)) {
      if (!negative.test(word)) {
        // Other nouns in the request cannot reverse an explicit exchange.
        const forms = readingWords(word).flat();
        if (!forms.length) return [];
        ordered.push(forms);
      }
      continue;
    }
    if (!word || words.some(other => word !== other && other.includes(word))) continue;
    groups.push([]);
    add(word.split(negative, 1)[0]!, groups.length);
    if (!groups.at(-1)!.length) groups.pop();
  }
  if (groups.length < 2 || !knownCount) return [];
  const candidates = index.cooccurrences(groups);
  if (!candidates.length) return [];
  for (const part of focus.slice(0, 100).split(/[，。！？!?；;、\s]/u)) {
    if (!orderedDetail(part)) add(part.split(negative, 1)[0]!, 0);
  }
  const results: { row: PassageRecord; score: number }[] = [];
  for (const row of candidates) {
    if (exclude.has(row.id)) continue;
    const { text } = index.view(row);
    if (ordered.some(forms => !forms.some(form => text.includes(form)))) continue;
    const hits: Hit[] = [];
    for (const [glyph, root] of roots) {
      for (let at = text.indexOf(glyph); at >= 0; at = text.indexOf(glyph, at + 1)) {
        hits.push({ ...root, at });
      }
    }
    hits.sort((a, b) => a.at - b.at);
    let best = 0;
    for (let i = 0; i < hits.length; i++) {
      const start = hits[i]!.at;
      let seen = 0, owners = 0, planned = 0, known = false, total = 0, extras = 0;
      for (let j = i; j < hits.length; j++) {
        const hit = hits[j]!, span = hit.at - start;
        if (span > 48) break;
        if (seen & hit.bit) continue;
        seen |= hit.bit;
        if (hit.owner) {
          if (!(owners & (1 << hit.owner))) planned++;
          owners |= 1 << hit.owner;
          known ||= hit.known;
        } else if (++extras > 2) continue;
        total += hit.weight;
        if (!known || planned < 2) continue;
        const stops = text.slice(start, hit.at).match(/[。！？!?]/gu)?.length ?? 0;
        if (stops > 2 && (planned < 3 && !extras)) continue;
        const score = total + 3 * (planned - 2) - Math.log2(1 + span / 4) - stops;
        if (score > best) best = score;
      }
    }
    if (best >= 8) {
      // An exact expression in a longer plan and an explicit work name
      // refine the comparison only after two independent roots were found.
      const literal = words.some(w => w.length >= 2 && text.includes(w));
      const source = words.includes(row.source);
      results.push({ row, score: best + (literal ? 2 : 0) + (source ? 5 : 0) - Math.log2(1 + text.length / 48) });
    }
  }
  return results.sort((a, b) => b.score - a.score || a.row.text.length - b.row.text.length);
}
