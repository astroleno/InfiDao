/** @jest-environment node */
import { poetryNouns } from '@/lib/content/poetry-cues';
import { poetryEvidence } from '@/lib/content/poetry-evidence';
import { readingCues } from '@/lib/content/reading-cues';
import type { ContentDatabase } from '@/lib/content/sqlite';
import { resetContentStore, searchPoetry } from '@/lib/content/store';

const images = (terms: string[], focus = '') => readingCues(terms, focus, 'poetry');

test('a classifier must follow a numeral before an isolated noun is expanded', () => {
  expect(poetryNouns('阵雨 对门 把门 扇门 头牛')).toBe('阵雨 对门 把门 扇门 头牛');
  expect(poetryNouns('一阵雨 一扇门 两头牛')).toBe('下雨 门户 黄牛');
});

test('counts distinct objects across terms before secondary details of a long first term', () => {
  const plan = images(['一把扇', '一只鹤', '一壶茶']);
  expect(plan).toEqual(images(['團扇', '白鶴', '喝茶']));
  expect(images(['一把扇', '团扇', '折扇'])).toEqual([]);
  const layered = images(['灯下喝茶看云和星星', '白鹤', '小桥', '火炉']);
  expect(layered).toEqual(images(['灯光', '白鹤', '小桥', '炉子']));
  expect(images(['白鹤'], '不谈寺院和火炉，只看竹林里的云彩')).toEqual(images(['仙鹤', '竹子']));
  expect(images(['排除白鹤'], '竹林里有盏灯')).toEqual([]);
});

// Simulate a shard where each requested posting contains the same rows.
// This separates FTS coincidences from the evidence in the source.
function postings(count: number) {
  const all = jest.fn((_query: string, limit: number) =>
    Array.from({ length: Math.min(count, limit) }, (_, rowid) => ({ rowid })));
  const get = jest.fn((rowid: number) => ({ rowid }));
  const db = { prepare: () => ({ all, get }) } as unknown as ContentDatabase;
  return { all, get, db };
}

test('short roots require local, independent, uncommon evidence in the original', () => {
  const groups = [['茶', '煮茶'], ['炉', '火炉']];
  const { db } = postings(1);
  const rare = poetryEvidence([db], groups, 1000)!;
  const strength = (text: string) => rare.strength(0, 0, text);
  expect(strength('煮茶温火炉')).toBeGreaterThan(strength('茶烟绕炉'));
  expect(strength('茶烟绕炉')).toBeGreaterThan(0);
  expect(strength('茶烟。炉火')).toBe(0);
  expect(strength('茶' + '风'.repeat(12) + '炉')).toBe(0);
  expect(strength('煮茶' + '风'.repeat(65) + '火炉')).toBe(0);
  expect(poetryEvidence([db], [['煮茶'], ['茶']], 1000)!.strength(0, 0, '煮茶')).toBe(0);
  expect(poetryEvidence([db], groups, 4)!.strength(0, 0, '茶烟绕炉')).toBe(0);
});

test('posting lookup bounds both overflow and extra reads, and keeps cached IDs local to a shard', () => {
  const sparse = postings(10), saturated = postings(1000);
  const groups = images(['竹林', '白鹤']);
  const plan = poetryEvidence([sparse.db, saturated.db], groups, 2000)!;
  const rows = plan.extra(0, new Set([0, 1]));
  expect(rows).toEqual([{ rowid: 2 }, { rowid: 3 }, { rowid: 4 }, { rowid: 5 }]);
  expect(plan.extra(1, new Set())).toEqual([]);
  expect(saturated.get).not.toHaveBeenCalled();
  poetryEvidence([sparse.db], groups, 1000);
  expect(sparse.all).toHaveBeenCalledTimes(2);
  for (const [query, limit] of sparse.all.mock.calls) {
    expect(query).toMatch(/^body : /);
    expect(limit).toBeLessThanOrEqual(33);
  }
});

test('overflow cannot erase verified evidence in a passage already read by ordinary search', () => {
  const shard = postings(48);
  shard.all.mockImplementationOnce(() => [{ rowid: 47 }]);
  const plan = poetryEvidence([shard.db], [['竹林'], ['雨', '夜雨']], 1000)!;
  expect(plan.extra(0, new Set())).toEqual([]);
  expect(plan.strength(0, 47, '竹林深处听夜雨')).toBeGreaterThan(0);
  expect(plan.strength(0, 47, '竹林深处闻鹧鸪')).toBe(0);
  expect(shard.get).not.toHaveBeenCalled();
});

const withPoetry = process.getBuiltinModule?.('node:sqlite') ? describe : describe.skip;
withPoetry('distinct scenes in the installed pack', () => {
  afterAll(resetContentStore);

  test.each([
    { terms: ['白鹭', '黄莺', '夏天'], fragment: '漠漠水田飛白鷺' },
    { terms: ['拐杖', '门外', '夕阳'], fragment: '倚杖柴門外' },
  ])('locates the source for $terms using nearby independent images', async ({ terms, fragment }) => {
    const rows = await searchPoetry(terms.join(' '), 12, terms, images(terms));
    expect(rows.slice(0, 3).some(row => row.passage.text.includes(fragment))).toBe(true);
  });
});
