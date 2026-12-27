/** @jest-environment node */
import { coreRoots } from '@/lib/content/core-roots';
import { foldReading } from '@/lib/content/reading-forms';
import { buildReadingIndex } from '@/lib/flow/reading-index';
import { nearbyRoots } from '@/lib/flow/core-nearby';
import { flowCorpus } from '@/lib/flow/candidates';
import type { PassageRecord } from '@/types';

const passage = (text: string): PassageRecord => ({
  text, id: text, textHash: text, corpusVersion: 'guji-core-v1', chapter: '', source: '',
  workTitle: '', workId: '', collection: '', section: 1,
});

test('root vocabulary is unambiguous and attested in multiple independent works', async () => {
  const aliases = new Set<string>(), witnesses = new Map<string, Set<string>>();
  for (const [words, alternatives] of coreRoots) {
    for (const alias of words.split(' ')) {
      expect(alias).toMatch(/^\p{Script=Han}{1,5}$/u);
      expect(aliases.has(alias)).toBe(false);
      aliases.add(alias);
    }
    for (const glyph of alternatives) witnesses.set(glyph, new Set());
  }
  for (const row of await flowCorpus()) {
    if (row.corpusVersion !== 'guji-core-v1') continue;
    for (const glyph of foldReading(row.text)) witnesses.get(glyph)?.add(row.source);
  }
  expect([...witnesses].filter(([, books]) => books.size < 2)).toEqual([]);
});

test('short senses combine with different neighbours without altering originals or recalling excluded rows', () => {
  const vessel = passage('風急，舟失其楫。'), sound = passage('夜聞舟中鼓琴。');
  const index = buildReadingIndex([vessel, sound, passage('楫。'), passage('風止。'),
    { ...vessel, id: 'sample', corpusVersion: 'sample' }]);
  const find = (...terms: string[]) => nearbyRoots(terms, index, new Set()).map(hit => hit.row);
  expect(find('船隻', '搖槳')).toEqual([vessel]);
  expect(find('小船', '弹琴')).toEqual([sound]);
  expect(find('船只', '船舶')).toEqual([]);
  expect(nearbyRoots(['船只', '摇桨'], index, new Set([vessel.id]))).toEqual([]);
  expect(vessel.text).toBe('風急，舟失其楫。');
});

test('an angle, a negated sense, repeated forms and distant evidence cannot replace a second planned clue', () => {
  const index = buildReadingIndex([passage('夕阳西下，舟行。'), passage('马食粟。'),
    passage('豕与彘。'), passage('舟' + '行'.repeat(50) + '琴')]);
  const find = (terms: string[], angle = '') => nearbyRoots(terms, index, new Set(), angle);
  expect(find(['小船', '琴声'], '傍晚日落')).toEqual([]);
  expect(find(['猪肉', '猪'])).toEqual([]);
  expect(find(['马匹', '没有粮食'])).toEqual([]);
  expect(find(['小船', '日落'], '查天气预报')).toEqual([]);
});

test('other strong terms must not reverse an ordered exchange', () => {
  const same = passage('鼓琴饮酒，以牛易羊。'), reversed = passage('鼓琴饮酒，以羊易牛。');
  const index = buildReadingIndex([same, reversed]);
  const select = (exchange: string) => nearbyRoots(['弹古琴', '喝酒', exchange], index, new Set()).map(hit => hit.row);
  expect(select('以牛代羊')).toEqual([same]);
  expect(select('以羊代牛')).toEqual([reversed]);
});
