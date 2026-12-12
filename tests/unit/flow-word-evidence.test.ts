/** @jest-environment node */
import { randomUUID } from 'node:crypto';
import { resolveContentScope } from '@/lib/content/scope';
import { findFlowPassage, wordEvidenceFor } from '@/lib/flow/candidates';
import { compactCandidates } from '@/lib/flow/context';
import type { FlowEvent, FlowReadingContext } from '@/lib/flow/contracts';
import { flowJson } from '@/lib/flow/model';
import { runFlow } from '@/lib/flow/service';
import { wordReference } from '@/lib/flow/word-evidence';
import type { PassageRecord } from '@/types';

jest.mock('@/lib/flow/model', () => ({ flowJson: jest.fn(), flowModelConfig: () => ({ model: 'word-test' }) }));

function click(marked: string): FlowReadingContext {
  const [before, word, after] = marked.split('|') as [string, string, string];
  return { word, before, after, source: '原文', surface: 'quote', quote: before + word + after };
}

test.each([
  ['独乐乐，与人|乐|乐，孰乐？', 'liji-17-1'],
  ['独乐乐，与人乐|乐|，孰乐？', 'mengzi-2-6'],
  ['独乐乐，与人乐乐，孰|乐|？', 'mengzi-2-6'],
  ['好之者，不如|乐|之者。', 'lunyu-7-17'],
  ['学而时|习|之', 'lunyu-19-3'],
  ['学而不|思|则罔', 'mengzi-9-16'],
  ['|学|而时习之', 'xunzi-1-1'],
  ['敏而好学，|不耻下问|', 'liji-16-16'],
  ['刑不上|大夫|', 'hanfeizi-12-7'],
  ['|择|其善者而从之', 'zhongyong-1-31'],
  ['见不贤而内|自省|也', 'lunyu-7-20'],
  ['人不知，而不|愠|', 'lunyu-1-12'],
  ['其|恕|乎！己所不欲，勿施于人。', 'lunyu-6-26'],
  ['|仁|者爱人', 'mengzi-7-25'],
  ['|礼|之用，和为贵', 'lunyu-13-23'],
  ['君子|和|而不同', 'lunyu-1-7'],
  ['|忠告|而善道之', 'xunzi-2-1'],
  ['以文会|友|', 'lunyu-12-24'],
  ['言而有|信|', 'lunyu-2-17'],
  ['民无|信|不立', 'lunyu-12-11'],
  ['|过|而不改', 'lunyu-19-17'],
  ['过而|不改|', 'lunyu-19-17'],
  ['不迁|怒|', 'lunyu-16-14'],
  ['|敏|于行', 'lunyu-2-10'],
  ['观|水|有术', 'mengzi-11-23'],
])('the context %s resolves to an existing exact comparison', async (marked, id) => {
  const { reference } = await wordEvidenceFor(click(marked), await resolveContentScope(), new Set(), []);
  expect(reference?.passage.id).toBe('rysxguji-' + id);
  expect(reference!.passage.text).toContain(reference!.phrase);
});

test('unknown senses, modern text, stale versions, excluded sources and read quotations stay out', async () => {
  const input = click('与人乐乐，孰|乐|？'), scope = await resolveContentScope();
  const { sourceId, phrase } = wordReference(input)!;
  expect(wordReference(click('有朋自远方来，不亦|乐|乎？'))).toBeUndefined();
  expect(wordReference(click('闻之。|乐|在其中'))).toBeUndefined();
  expect(wordReference({ ...input, surface: 'meaning' })).toBeUndefined();
  expect(wordReference({ ...input, surface: 'reflection' })).toBeUndefined();
  expect(await wordEvidenceFor(input, { ...scope, versions: { core: 'stale' } }, new Set(), [])).toEqual({});
  expect(await wordEvidenceFor(input, scope, new Set([sourceId]), [])).toEqual({});
  expect(await wordEvidenceFor(input, scope, new Set(), [phrase.replace('，', '')])).toEqual({});
});

const row = (id: string, text: string): PassageRecord => ({
  id, source: id, chapter: id, text, collection: 'core', workId: id, workTitle: id, section: 1, corpusVersion: 'test', textHash: id,
});
const pool = () => Array.from({ length: 40 }, (_, i) => row(String(i), '普通候选'));

test('a new book uses only one replaceable slot, even when the 40th passage made the shortlist', async () => {
  const rows = pool();
  for (const item of rows.slice(6, 39)) item.source = '0';
  rows[39]!.text = '先其易者，后其节目';
  const terms = ['先其易者，后其节目'];
  const word = await wordEvidenceFor(click('好之者，不如|乐|之者'), await resolveContentScope(), new Set(), []);
  const result = compactCandidates(rows, terms, undefined, [], undefined, undefined, word);
  expect(result.passages.slice(0, 6)).toEqual(rows.slice(0, 6));
  expect(result.passages).toHaveLength(12);
  expect(result.passages).toContain(rows[39]);
  expect(result.passages.at(-1)).toBe(word.reference!.passage);
  expect(result.recalled).toHaveLength(40);
  expect(result.recalled).toEqual(expect.arrayContaining(result.passages));
  for (const item of rows) item.text = terms[0]!;
  const protectedRows = compactCandidates(rows, terms, undefined, [], undefined, undefined, word);
  expect(protectedRows.passages).toEqual(compactCandidates(rows, terms).passages);
  expect(protectedRows.recalled).toEqual(rows);
});

test('an unlisted word can recover a planned phrase without repeating the starting line', () => {
  const rows = pool();
  rows[11]!.text = '木石';
  rows[20]!.text = '既往之事';
  rows[21]!.text = '另有新义';
  const result = compactCandidates(rows, ['木石', '既往之事', '另有新义'], undefined, ['既往之事。'], undefined, undefined, {});
  expect(result.passages).toContain(rows[11]);
  expect(result.passages.at(-1)).toBe(rows[21]);
  expect(result.passages).toHaveLength(12);
});

test('preserves the same poem and compares details in the same sentence only', () => {
  const rows = pool();
  for (const item of rows) item.work = { workId: item.id, packId: 'poetry', revision: '1', start: 0, end: 15,
    title: '', author: '', dynasty: '', genre: '' };
  rows[0]!.text = '荷笠帶夕陽，青山獨歸遠。';
  rows[13]!.text = '二月黃鶯飛上林，春城紫禁曉陰陰。長樂鐘聲花外盡，龍池柳色雨中深。';
  rows[14]!.text = '姑蘇城外寒山寺，夜半鐘聲到客船。';
  const same = { sourceId: '0', excerpt: { text: rows[0]!.text, start: 0, end: rows[0]!.text.length } };
  const poem = { word: '鐘聲', quote: '蒼蒼竹林寺，杳杳鐘聲晚。', offset: 8, workId: '0' };
  const compare = () => compactCandidates(rows, [], undefined, [], same, undefined, { poem });
  expect(compare().passages[0]).toBe(rows[0]);
  expect(compare().passages.at(-1)).toBe(rows[14]);
  rows[14]!.work!.workId = '0';
  expect(compare().passages).toEqual(rows.slice(0, 12));
});

test.each([true, false])('a real source restart still requires independent review (accepted %s)', async accepted => {
  jest.clearAllMocks();
  const source = (await findFlowPassage('rysxguji-mengzi-2-1'))!;
  const origin = '独乐乐，与人乐乐，孰乐？', quoteStart = source.text.indexOf(origin), start = quoteStart + origin.lastIndexOf('乐');
  const { corpusVersion, textHash } = source, events: FlowEvent[] = [];
  const { sourceId, phrase: quote } = wordReference(click('与人乐乐，孰|乐|？'))!;
  const reflection = '问与人同乐，接着看谁的快乐能引起百姓的回应。';
  jest.mocked(flowJson).mockResolvedValueOnce({ sense: '同享的快乐', direction: '从独乐到众乐', terms: ['与人乐乐', '独乐乐'] })
    .mockImplementationOnce(async (_, raw) => {
      const input = raw as { candidates: { sourceId: string; text: string }[]; seed: string };
      expect(input.seed).toBe('');
      expect(input.candidates.find(item => item.sourceId === sourceId)?.text).toContain(quote);
      expect(input.candidates.length).toBeLessThanOrEqual(12);
      expect(events.some(event => event.type === 'head')).toBe(false);
      return { frames: [{ sourceId, quote, meaning: '', reflection, relevance: .95, anchors: [] }] };
    }).mockImplementationOnce(async (_, raw) => {
      const { id, original } = (raw as { frames: { id: string; original: string }[] }).frames[0]!;
      expect(original).toContain(quote);
      return { frames: [{ id, relevant: accepted, meaning: '', reflection, anchorIds: [] }] };
    });
  const running = runFlow({ op: 'open', graph: true, seed: '原来的心事', requestId: randomUUID(),
    restartFrom: { sourceId: source.id, corpusVersion, textHash, quoteStart, quoteEnd: quoteStart + origin.length },
    selection: { start, end: start + 1, corpusVersion, textHash },
  }, randomUUID(), new AbortController().signal, event => events.push(event));
  if (accepted) {
    await running;
    expect(events.at(-1)).toMatchObject({ type: 'done', chain: { frames: [{ sourceId, quote, ready: true }] } });
  } else {
    await expect(running).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
    expect(events.some(event => 'chain' in event)).toBe(false);
  }
  expect(flowJson).toHaveBeenCalledTimes(3);
});
