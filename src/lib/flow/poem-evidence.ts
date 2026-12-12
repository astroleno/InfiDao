import { poetryBodyMatches } from '@/lib/content/store';
import { repeatsQuotation } from './context';
import type { WordEvidence } from './word-evidence';

const { normalize } = require('../../../shared/content/text.cjs') as { normalize: (text: string) => string };
type Selection = NonNullable<WordEvidence['poem']>;

// Short expressions for searching the active anthology. A shared motif
// alone is insufficient. A second image must occur in the same context.
const motifs = [
  ['故乡', '家乡', '异乡', '故里', '乡关', '故园', '乡心', '乡思'],
  ['家人', '亲人', '思亲', '兄弟', '亲友', '父母', '慈母', '家书', '骨肉'],
  ['故人', '知己', '故交', '旧友', '友人', '相知'],
  ['远行', '旅途', '游子', '临行', '行人', '出门', '征人', '远游'],
  ['寒衣', '征衣', '授衣', '捣衣', '裁衣', '缝衣', '衣裳', '衣'],
  ['多病', '衰老', '年老', '暮年', '白首', '衰病', '老去', '残年'],
  ['老马', '骐骥', '老骥', '病马', '千里马', '骏马'],
  ['重阳', '重九', '九日', '茱萸'],
  ['赏菊', '菊花', '黄花', '篱菊', '采菊'],
  ['饮酒', '杯酒', '把酒', '载酒', '举杯', '对酒', '醉'],
  ['明月', '月色', '山月', '月光', '月明', '月华', '望月'],
  ['归雁', '鸿雁', '雁字', '雁书', '征鸿', '孤雁'],
  ['送别', '别离', '离别', '送君', '送客', '离人', '离情', '送行'],
  ['秋光', '秋色', '秋夜', '秋意', '秋风', '秋日'],
  ['春光', '春色', '春意', '春风', '春日'],
  ['落花', '飞花', '花落', '残红', '落红', '花谢'],
  ['笛声', '吹笛', '羌笛', '横笛', '闻笛'],
  ['钟声', '暮钟', '晚钟', '夜钟', '疏钟'],
  ['客船', '扁舟', '孤舟', '行舟', '渔舟', '夜泊'],
  ['边关', '边塞', '塞外', '关山', '玉门', '边城'],
];

export async function poemEvidenceFor(poem: Selection, focus: string, terms: string[], version: string,
  excluded: ReadonlySet<string>, avoid: string[]): Promise<WordEvidence> {
  const fallback = { poem };
  if (!/^\p{Script=Han}{2,8}$/u.test(poem.word) || poem.quote.slice(poem.offset, poem.offset + poem.word.length) !== poem.word) return fallback;
  const key = normalize(poem.word).replace(/^(重阳|中秋|端午|七夕)节$/u, '$1');
  const group = motifs.find(words => words.includes(key));
  const aliases = [...new Set([key, ...(group ?? [])])];
  const angle = normalize(focus), planned = normalize(terms.join(' ')), source = normalize(poem.quote);
  const related = motifs.flatMap(words => {
    if (words === group) return [];
    const triggers = words.filter(term => term.length >= 2);
    const weight = triggers.some(term => planned.includes(term) && !source.includes(term)) ? 4 :
      triggers.some(term => angle.includes(term)) ? 2 : triggers.some(term => source.includes(term)) ? 1 : 0;
    return weight ? [{ words, weight }] : [];
  }).sort((a, b) => b.weight - a.weight);
  // Single characters such as 衣 need a second search key. Bound the OR
  // terms and let the index abstain when the matches are too broad.
  const keys = aliases.filter(term => term.length >= 2);
  if (group?.some(term => term.length === 1)) {
    const companions = related[0]?.words.filter(term => term.length >= 2).slice(0, 4) ?? [];
    keys.length = Math.min(keys.length, 8 - companions.length);
    keys.push(...companions);
  }
  const nearby = poem.quote.slice(0, poem.offset).split(/[。！？!?\n]/u).at(-1)! +
    poem.quote.slice(poem.offset + poem.word.length).split(/[。！？!?\n]/u)[0]!;
  const details = new Set([...normalize(nearby)].filter(c => /\p{Script=Han}/u.test(c) &&
    !key.includes(c) && !'兮之其以而又亦未不如有无来是于何我君人一二三四五六七八九十'.includes(c)));
  if (!details.size && !related.length) return fallback;
  const matches = await poetryBodyMatches(keys, version).catch(() => undefined);
  if (!matches?.length) return fallback;
  let best = 0, reference: WordEvidence['reference'];
  for (const passage of matches) {
    if (!passage.work || passage.work.workId === poem.workId || excluded.has(passage.id)) continue;
    const lines = passage.text.match(/[^。！？!?\r\n]+[。！？!?]*/gu) || [];
    const normalized = lines.map(normalize);
    for (const [i, line] of lines.entries()) {
      if (line.length > 80) continue;
      const text = normalized[i]!;
      const noun = aliases.find(term => text.includes(term));
      if (!noun || repeatsQuotation(line, avoid)) continue;
      const at = text.indexOf(noun);
      const vicinity = text.slice(Math.max(0, at - 14), at) + text.slice(at + noun.length, at + noun.length + 14);
      const shared = noun === key ? [...details].filter(char => vicinity.includes(char)).length : 0;
      const images = related.filter(({ words }) => words.some(term => vicinity.includes(term)));
      let score = shared + images.reduce((sum, image) => sum + 2 * image.weight, 0);
      // Only a separate, planned image can cross a sentence boundary.
      // A coincidental shared character in a neighbouring line never counts.
      if (noun.length >= 2 && related.some(image => image.weight > 1 && !images.includes(image))) {
        for (const index of [i - 1, i + 1]) {
          const neighbor = normalized[index];
          if (!neighbor || neighbor.length > 40 || repeatsQuotation(lines[index]!, avoid)) continue;
          const second = related.find(image => image.weight > 1 && !images.includes(image) &&
            image.words.some(term => term.length > 1 && neighbor.includes(term)));
          if (second) { score += second.weight; break; }
        }
      }
      if (!score) continue;
      if (noun === key) score++;
      if (score > best) {
        best = score;
        reference = { passage, sourceId: passage.id, phrase: line };
      }
    }
  }
  return reference ? { reference } : fallback;
}
