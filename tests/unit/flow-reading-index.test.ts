import { cueMatch, coreReadingPlan } from '@/lib/content/reading-cues';
import { buildReadingIndex } from '@/lib/flow/reading-index';
import { nearbyDetails } from '@/lib/flow/nearby-details';
import { candidatesFor } from '@/lib/flow/candidates';
import { compactCandidates } from '@/lib/flow/context';
import type { PassageRecord } from '@/types';

function passage(text: string, id = text): PassageRecord {
  return { text, id, source: '', workTitle: '', workId: '', collection: '', chapter: '', section: 1,
    textHash: id, corpusVersion: 'guji-core-v1' };
}

test('two common clues can meet outside either first page, without leaking other editions', () => {
  const together = passage('羣鳥歸林，漁舟徐行。');
  const single = Array.from({ length: 40 }, (_, i) => [passage('群鸟群鸟' + i), passage('渔舟' + i)]).flat();
  const index = buildReadingIndex([...single, together, { ...together, id: 'draft', corpusVersion: 'sample' }]);
  expect(index.frequency('鸟')).toBe(41);
  expect(index.cooccurrences([['群鸟'], ['漁舟']])).toEqual([together]);
  expect(index.cooccurrences([['群鸟'], ['羣鳥']])).toEqual([]);
  expect(index.cooccurrences([['群鸟', '渔舟'], ['无此词']])).toEqual([]);
  expect(index.cooccurrences([['鳥']])).toEqual([]);
  expect(index.cooccurrences([['渔舟'], ['鸟']])[0]?.text).toBe('羣鳥歸林，漁舟徐行。');
});

test('partial details need nearby and distinct glyphs from independent planned words', () => {
  const match = passage('燕飛，南風起，霜落。');
  const index = buildReadingIndex([match, passage('燕燕，霜霜。'), passage('燕南。朝發。暮宿。霜落。'),
    passage('燕南' + '之'.repeat(36) + '霜落。'), passage('燕南行。有霜。')]);
  const find = (...terms: string[]) => nearbyDetails(terms, index, new Set()).map(x => x.row);
  expect(find('燕子', '南风', '下霜')[0]).toBe(match);
  expect(find('燕子', '下霜')).toEqual([]);
  expect(find('燕南霜', '燕南霜', '南霜')).toEqual([]);
  expect(find('燕南', '燕南霜')).toEqual([]);
  expect(find('燕子', '南风', '下霜')).toHaveLength(2);
  expect(nearbyDetails(['燕子', '南风', '下霜'], index, new Set([match.id])).map(x => x.row)).not.toContain(match);
});

test('unrelated modern objects cannot get promoted on two stray characters', async () => {
  const { flowCorpus } = await import('@/lib/flow/candidates');
  const index = buildReadingIndex(await flowCorpus());
  for (const pair of [['蓝牙', '耳机'], ['高铁', '动车'], ['智能手机', '定位']]) {
    expect(nearbyDetails(pair, index, new Set())).toEqual([]);
  }
});

test('rival accounts of the last basket survive compaction, exclusion and a pinned result', async () => {
  const terms = ['堆山', '最后一筐'];
  const rows = await candidatesFor(terms, '', new Set());
  const { input } = compactCandidates(rows, terms);
  const first = input.slice(0, 6).map(row => row.text).join('\n');
  expect(first).toContain('未成一篑');
  expect(first).toContain('功亏一篑');
  const book = rows.find(row => row.text.includes('功亏一篑'))!;
  const hidden = new Set([book.id]);
  expect((await candidatesFor(terms, '', hidden)).map(x => x.id)).not.toContain(book.id);
  expect((await candidatesFor(terms, '', hidden, book.id))[0]?.id).toBe(book.id);
});

test('scatter matching cannot override the direction of a predicate', () => {
  const index = buildReadingIndex([passage('吾不忍其觳觫，以羊易之。'), passage('朋友信之。')]);
  expect(nearbyDetails(['以牛代羊', '不忍心'], index, new Set())).toEqual([]);
  expect(nearbyDetails(['朋友', '不守信用'], index, new Set())).toEqual([]);
});

test('a focus detail can support two planned words, but cannot replace either of them', () => {
  const near = passage('鹤与鹿遇霜。'), far = passage('鹤与鹿。霜落。');
  const index = buildReadingIndex([near, far, passage('鹤遇霜。')]);
  expect(nearbyDetails(['仙鹤', '小鹿'], index, new Set(), '早霜').map(hit => hit.row)).toEqual([near]);
  expect(nearbyDetails(['仙鹤'], index, new Set(), '鹿与霜')).toEqual([]);
  expect(nearbyDetails(['仙鹤', '小鹿'], index, new Set(), '鹿和鹤')).toEqual([]);
  expect(nearbyDetails(['仙鹤', '小鹿'], index, new Set([near.id]), '早霜')).toEqual([]);
});

test('an indexed projection returns the same literal offsets even for supplementary characters', () => {
  const row = passage('纁色，目覩。');
  const index = buildReadingIndex([row]);
  const result = cueMatch(index.view(row), [['𫄸色'], ['目睹']]);
  expect(result).toEqual(cueMatch(row.text, [['𫄸色'], ['目睹']]));
  expect(row.text.slice(result!.start, result!.end)).toBe('纁色，目覩');
});

test('a rare component must corroborate a known idea in the same close phrase', () => {
  const rare = (glyph: string) => glyph === '雾' ? 19 : 900;
  const plan = coreReadingPlan(['读书', '雾气'], '', rare);
  expect(cueMatch('为学如雾。', plan)).toMatchObject({ weak: true });
  expect(cueMatch('为学。朝雾。', plan)).toBeUndefined();
  expect(cueMatch('为学如雾。', coreReadingPlan(['读书', '雾气'], '', () => 900))).toBeUndefined();
  expect(cueMatch('为学如雾。', coreReadingPlan(['读书', '没有雾气'], '', rare))).toBeUndefined();
  expect(cueMatch('雾雪。', coreReadingPlan(['雾气', '残雪'], '', () => 1))).toBeUndefined();
});

test('direction and explicit exclusions survive all retrieval paths on the pinned edition', async () => {
  const front = async (terms: string[], focus = '') => (await candidatesFor(terms, focus, new Set()))
    .slice(0, 6).map(row => row.text).join('\n');
  expect(await front(['以羊代牛', '不忍心'])).toContain('以羊易之');
  expect(await front(['以牛代羊', '不忍心'])).not.toContain('以羊易之');
  expect(await front(['小孩', '儿童'], '排除落井的故事，只关心童蒙教育')).not.toMatch(/入[于於]井/u);
  expect(await front(['老师', '军队'])).not.toMatch(/师治兵|师观兵|百人为师|舞师掌教兵舞|教不习，师不众/u);
  const lead = await front(['朋友', '不值得信任']);
  expect(lead).toMatch(/朋友不信|不信乎朋友/u);
  expect(lead).not.toMatch(/朋友信之/u);
});
