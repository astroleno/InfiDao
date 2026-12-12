/** @jest-environment node */
import { contentCatalog, readPoetryManifest } from '@/lib/content/registry';
import { openContentDatabase, type SQLiteRow } from '@/lib/content/sqlite';
import { poetryBodyMatches, resetContentStore, searchPoetry } from '@/lib/content/store';

const { encode, packJSON, unpackJSON } = require('../../../shared/content/codec.cjs');

jest.mock('@/lib/content/registry', () => ({
  contentCatalog: jest.fn(), readPoetryManifest: jest.fn(), verifyPoetryFiles: jest.fn(), contentRoot: () => '/data',
}));
jest.mock('@/lib/content/sqlite', () => ({ openContentDatabase: jest.fn() }));
jest.mock('../../../shared/content/codec.cjs', () => {
  const codec = jest.requireActual('../../../shared/content/codec.cjs');
  return { ...codec, unpackJSON: jest.fn(codec.unpackJSON) };
});

afterEach(() => {
  resetContentStore();
  jest.clearAllMocks();
});

function passageRow(rowid: number, id: string, workId: string, workTitle: string, text: string, author = '佚名') {
  return { rowid, json: packJSON({ id, workId, workTitle, source: workTitle, chapter: '', text, work: { author } }),
    vector: encode(new Uint8Array(256)) };
}

function searchRows(shards: Array<{ broad: SQLiteRow[]; precise: SQLiteRow[] }>) {
  jest.mocked(contentCatalog).mockResolvedValue({ schemaVersion: 1, coreVersion: 'core', poetryManifests: ['current'] });
  jest.mocked(readPoetryManifest).mockResolvedValue({ version: 'current',
    shards: shards.map((_, index) => ({ path: `${index}.sqlite` })),
  } as Awaited<ReturnType<typeof readPoetryManifest>>);
  jest.mocked(openContentDatabase).mockImplementation(file => {
    const rows = shards[Number(file.match(/(\d+)\.sqlite$/)?.[1])]!;
    return { close: jest.fn(), exec: jest.fn(), prepare: (sql: string) => ({
      get: () => ({ value: 'poetry-ngram-v2:64:deflate-1' }),
      all: () => sql.includes('bm25(search,') ? rows.broad : rows.precise,
    }) };
  });
}

test('overlapping FTS matches unpack once per shard and preserve exact priority and diversity', async () => {
  const literal = passageRow(1, 'p-literal', 'w-literal', '山中', '明月照松，靜聽風濤。');
  const title = passageRow(2, 'p-title', 'w-title', '明月照松', '石上流泉。');
  const author = passageRow(3, 'p-author', 'w-author', '古井', '獨坐高臺。', '明月照松');
  const sameText = passageRow(4, 'p-z-copy', 'w-other', '松林', '明月照松，静听风涛！');
  const sameWork = passageRow(5, 'p-other-passage', 'w-author', '古井', '忽有雁南飛。');
  const otherShard = passageRow(1, 'p-other-shard', 'w-other-shard', '初雪', '梅香滿院。');
  searchRows([{ broad: [literal, title, author, sameText, sameWork], precise: [title, literal] },
    { broad: [otherShard], precise: [] }]);

  const found = await searchPoetry('明月照松');
  expect(unpackJSON).toHaveBeenCalledTimes(6);
  expect(found.map(({ passage, score }) => [passage.id, score])).toEqual([
    ['p-author', .999], ['p-title', .999], ['p-literal', .999], ['p-other-shard', .20],
  ]);
  expect(found[2]!.passage.text).toBe('明月照松，靜聽風濤。');
  expect(found[2]!.matchedTerms).toEqual(['月色', '明月', '月照', '照松']);
  expect(Object.keys(found[2]!)).toEqual(['passage', 'score', 'matchedTerms']);
});

test('invalid dimensions still reject the first matching row', async () => {
  const invalid = { ...passageRow(1, 'p-literal', 'w-literal', '山中', '明月照松'), vector: encode(new Uint8Array(255)) };
  searchRows([{ broad: [invalid], precise: [invalid] }]);
  await expect(searchPoetry('明月照松')).rejects.toThrow('Content embedding has invalid dimensions');
  expect(unpackJSON).toHaveBeenCalledTimes(1);
});

test('warm searches reuse only decoded sources, with fresh scores and isolated results', async () => {
  const broad = [passageRow(1, 'p-moon', 'w-moon', '山中', '明月照松，靜聽風濤。')];
  searchRows([{ broad, precise: [] }]);
  const first = (await searchPoetry('明月照松'))[0]!;
  first.passage.work!.author = '已改';
  const second = (await searchPoetry('风涛'))[0]!;
  expect(second.passage.work!.author).toEqual('佚名');
  expect(second.matchedTerms).not.toEqual(first.matchedTerms);
  expect(second.score).toBeLessThan(first.score);
  expect(unpackJSON).toHaveBeenCalledTimes(1);

  resetContentStore();
  broad[0] = passageRow(1, 'p-new', 'w-new', '山中', '松下聽風濤。');
  expect((await searchPoetry('风涛'))[0]!.passage.id).toBe('p-new');
  expect(unpackJSON).toHaveBeenCalledTimes(2);
});

test('the least recently read source is evicted at the per-shard bound', async () => {
  const rows = Array.from({ length: 49 }, (_, i) => passageRow(i + 1, 'p' + i, 'w' + i, '山中', '明月照松'));
  const broad = [rows[0]!];
  searchRows([{ broad, precise: [] }]);
  for (const row of [...rows.slice(0, 48), rows[0]!, rows[48]!, rows[0]!, rows[1]!]) {
    broad[0] = row;
    expect((await searchPoetry('明月照松'))[0]!.passage.id).toBe('p' + (row.rowid - 1));
  }
  expect(unpackJSON).toHaveBeenCalledTimes(50);
});

test('body alternatives reuse decoded rows without leaking changes or decoding an overflowing result', async () => {
  const row = passageRow(1, 'p-moon', 'w-moon', '山中', '明月照松，靜聽風濤。');
  const precise = [row];
  searchRows([{ broad: [row], precise }]);
  await searchPoetry('明月照松');
  const first = (await poetryBodyMatches(['明月', '月色'], 'current'))!;
  first[0]!.text = 'changed';
  expect((await poetryBodyMatches('明月', 'current'))?.[0]?.text).toBe('明月照松，靜聽風濤。');
  expect(unpackJSON).toHaveBeenCalledTimes(1);
  precise.push(...Array.from({ length: 64 }, (_, i) => ({ ...row, rowid: i + 2 })));
  expect(await poetryBodyMatches(['明月', '月色'], 'current')).toBeUndefined();
  expect(unpackJSON).toHaveBeenCalledTimes(1);
});
