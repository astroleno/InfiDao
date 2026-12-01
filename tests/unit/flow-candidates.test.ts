/** @jest-environment node */
import { candidatesFor, checkedQuote, flowCorpus } from '@/lib/flow/candidates';
import { lexicalBreaks } from '@/lib/flow/lexemes';
import { FLOW_PROMPT_VERSION } from '@/lib/flow/contracts';
import type { SemanticEntry } from '@/lib/flow/semantic-index';

jest.mock('@/lib/flow/lexemes', () => {
  const actual = jest.requireActual('@/lib/flow/lexemes');
  return { ...actual, lexicalBreaks: jest.fn(actual.lexicalBreaks) };
});

jest.mock('@/lib/content/store', () => ({
  poetryPassage: jest.fn(),
  searchPoetry: jest.fn(async () => ['p1', 'p2', 'p3'].map((id, index) => ({ score: .9 - index * .1,
    passage: { id: 'poetry-' + id, text: '山月照人归', textHash: id, corpusVersion: 'poetry:v1', source: '诗' + id, chapter: '' } }))),
}));

jest.mock('@/lib/data/corpus', () => ({ loadCorpus: jest.fn(async () => [
  { id: 'row-a', text: '物有本末，事有终始。', textHash: 'hash-a', corpusVersion: 'v1', source: '大学', workTitle: '大学', chapter: '经一章' },
  { id: 'row-b', text: '己所不欲，勿施于人。', textHash: 'hash-b', corpusVersion: 'v1', source: '论语', workTitle: '论语', chapter: '颜渊' },
  { id: 'row-c', text: '曰不以梦剧乱知谓之静。', textHash: 'hash-c', corpusVersion: 'v1', source: '荀子', workTitle: '荀子', chapter: '解蔽' },
  { id: 'row-d', text: '曰不以夢劇亂知謂之靜。', textHash: 'hash-d', corpusVersion: 'v1', source: '荀子', workTitle: '荀子', chapter: '解蔽' },
  { id: 'row-e', text: '訑訑之声音颜色距人於千里之外。', textHash: 'hash-e', corpusVersion: 'v1', source: '孟子', workTitle: '孟子', chapter: '告子下' },
]) }));

const entry: SemanticEntry = { id: 'row-a', textHash: 'hash-a', corpusVersion: 'v1', promptVersion: FLOW_PROMPT_VERSION,
  text: '独特标记', updated: 1 };

test('retrieval keeps canonical source text without segmenting every passage', async () => {
  const rows = await flowCorpus();
  expect(lexicalBreaks).not.toHaveBeenCalled();
  expect(rows[0]).not.toHaveProperty('lexicalBreaks');
  expect(JSON.parse(JSON.stringify(rows[0])).text).toBe('物有本末，事有终始。');
  await candidatesFor(['物有本末'], '先后', new Set());
  expect(lexicalBreaks).not.toHaveBeenCalled();
});

test('semantic retrieval uses only supplied visitor entries with current source identity', async () => {
  const retrieve = (entries: SemanticEntry[]) => candidatesFor(['独特标记'], '', new Set(), undefined, entries);
  expect(await retrieve([])).toEqual([]);
  expect((await retrieve([entry])).map(row => row.id)).toEqual(['row-a']);
  for (const invalid of [{ ...entry, textHash: 'old' }, { ...entry, corpusVersion: 'old' }, { ...entry, promptVersion: 'old' }, { ...entry, id: 'missing' }]) {
    expect(await retrieve([invalid])).toEqual([]);
  }
  expect(await retrieve([])).toEqual([]);
  expect(await candidatesFor(['独特标记'], '', new Set(['row-a']), undefined, [entry])).toEqual([]);
  expect((await candidatesFor([], '', new Set(['row-a']), 'row-a')).map(row => row.id)).toEqual(['row-a']);
});

test('turning poetry on keeps the classics in the pool instead of letting poems outrank them all', async () => {
  const ids = (await candidatesFor(['物有本末', '己所不欲'], '', new Set(), undefined, [], ['core', 'poetry'])).map(row => row.id);
  // Each pack keeps its own order; the model chooses between them.
  expect(ids.slice(0, 4).filter(id => id.startsWith('row-'))).toHaveLength(2);
  expect(ids.slice(0, 4).filter(id => id.startsWith('poetry-'))).toHaveLength(2);
  expect(ids.filter(id => id.startsWith('poetry-'))).toEqual(['poetry-p1', 'poetry-p2', 'poetry-p3']);
});

test('script equivalents recover canonical text once per term and prefer the original spelling', async () => {
  const traditional = '不以夢劇亂知謂之靜', simplified = '不以梦剧乱知谓之静';
  const rows = await candidatesFor([traditional], '', new Set());
  expect(rows.map(row => row.id).slice(0, 2)).toEqual(['row-d', 'row-c']);
  const combined = await candidatesFor([traditional, simplified], '', new Set());
  expect(combined.map(row => row.id).sort()).toEqual(['row-c', 'row-d']);
  expect(await candidatesFor([simplified, traditional, simplified], '', new Set())).toEqual(combined);
  const canonical = rows[1]!;
  expect(canonical).toMatchObject({ text: '曰不以梦剧乱知谓之静。', textHash: 'hash-c', corpusVersion: 'v1' });
  expect(checkedQuote(canonical, simplified)).toEqual({ quoteStart: 1, quoteEnd: 10 });
  expect(() => checkedQuote(canonical, traditional)).toThrow('经文出处尚未核实');
});

test('preserves a rare canonical spelling when its equivalent alone has no lexical hits', async () => {
  const simplified = '𫍙𫍙', canonical = '訑訑';
  expect(await candidatesFor([simplified], '', new Set())).toEqual([]);
  const expected = await candidatesFor([canonical], '', new Set());
  expect(expected.map(row => row.id)).toEqual(['row-e']);
  for (const terms of [[simplified, canonical], [canonical, simplified], [simplified, simplified, canonical, canonical]]) {
    expect(await candidatesFor(terms, '', new Set())).toEqual(expected);
  }
  expect(checkedQuote(expected[0], canonical)).toEqual({ quoteStart: 0, quoteEnd: 2 });
});
