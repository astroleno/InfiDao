/** @jest-environment node */
import { randomUUID } from 'node:crypto';
import { resolveContentScope } from '@/lib/content/scope';
import * as content from '@/lib/content/store';
import * as corpus from '@/lib/flow/candidates';
import { compactCandidates } from '@/lib/flow/context';
import { flowJson } from '@/lib/flow/model';
import { applyOpenSeedQuote, explicitOpenQuotation, readerQuotation, resolveOpenSeedQuote } from '@/lib/flow/open-seed-quote';
import { runFlow } from '@/lib/flow/service';
import { reviewRelations } from '@/lib/flow/relations';
import type { FlowEvent } from '@/lib/flow/contracts';
import type { PassageRecord } from '@/types';

jest.mock('@/lib/flow/model', () => ({ flowJson: jest.fn(), flowModelConfig: () => ({ model: 'open-quote-test' }) }));

jest.mock('@/lib/flow/relations', () => ({ reviewRelations: jest.fn() }));
jest.mock('@/lib/flow/candidates', () => ({
  ...jest.requireActual('@/lib/flow/candidates'),
  flowCorpus: jest.fn(),
  flowRawCorpus: jest.fn(),
}));

const row = (id: string, text: string): PassageRecord =>
  ({ id, text, corpusVersion: 'guji-core-v1', textHash: id, collection: 'core', source: id, chapter: id, section: 1, workId: id, workTitle: id });
const query = '我读到「穷则独善其身，达则兼善天下。」想看前文';
const canonical = '窮則獨善其身，達則兼善天下。';

const originalFlag = process.env.FLOW_READER_QUOTATIONS;
beforeEach(() => {
  process.env.FLOW_READER_QUOTATIONS = '1';
  jest.mocked(corpus.flowRawCorpus).mockImplementation(() => corpus.flowCorpus());
  jest.mocked(reviewRelations).mockImplementation(async frames => frames);
});

afterEach(() => {
  if (originalFlag === undefined) delete process.env.FLOW_READER_QUOTATIONS;
  else process.env.FLOW_READER_QUOTATIONS = originalFlag;
  jest.resetAllMocks();
});
afterAll(content.resetContentStore);

test('recognizes only a single complete Han quotation and refuses malformed requests', () => {
  expect(explicitOpenQuotation(query)?.key).toBe('穷则独善其身达则兼善天下');
  for (const seed of ['穷则独善其身', '「穷则独善其身」与「达则兼善天下」', '这是「穷则独善其身', '「啊」', '「辛勤25载」', '「穷则独善\n其身」', '『「穷则独善其身」』']) {
    expect(explicitOpenQuotation(seed)).toBeUndefined();
  }
});

test('the previous clause can stay inside one speaker’s quote but cannot cross speakers', async () => {
  const scope = await resolveContentScope();
  const same = row('one', '子曰：「三人行，必有我师焉。」');
  jest.mocked(corpus.flowCorpus).mockResolvedValue([same]);
  expect((await readerQuotation('必有我师焉上一句', scope)).adjacent).toMatchObject({ quote: '三人行，', quoteStart: 4 });
  const other = row('two', '甲曰：「三人行。」乙曰：「必有我师焉。」');
  jest.mocked(corpus.flowCorpus).mockResolvedValue([other]);
  expect((await readerQuotation('必有我师焉上一句', scope)).adjacent).toBeUndefined();
});

test.each([
  ['甲曰：“穷则独善其身。”乙曰：“达则兼善天下。”', '上一句'],
  ['有人问，达则兼善天下。', '上句'],
  ['穷则独善其身。达则兼善天下。', '前一句'],
  ['穷则独善其身，\n达则兼善天下。', '上半句'],
  ['穷则独善其身；达则兼善天下。', '上半句'],
  ['一言，二言，达则兼善天下。', '上一句'],
  ['穷则独善其身，达则兼善天下。穷则独善其身，达则兼善天下。', '上一句'],
])('previous lookup does not cross boundaries or resolve ambiguous %s for %s', async (text, question) => {
  jest.mocked(corpus.flowCorpus).mockResolvedValue([row('core-previous', text)]);
  const result = await readerQuotation('「达则兼善天下」的' + question, await resolveContentScope());
  expect(result.adjacent).toBeUndefined();
  expect(result.direct).toBeUndefined();
});

test('resolves canonical UTF-16 positions and keeps the original in one bounded window', async () => {
  const text = '𠮷。' + '之前。'.repeat(200) + canonical + '所问原文。' + '之后。'.repeat(200);
  const anchor = row('core-anchor', text);
  jest.mocked(corpus.flowCorpus).mockResolvedValue([anchor]);
  const scope = await resolveContentScope();
  const resolution = await resolveOpenSeedQuote(query, scope);
  const range = { sourceId: anchor.id, textHash: anchor.textHash, corpusVersion: anchor.corpusVersion,
    start: text.indexOf(canonical), end: text.indexOf(canonical) + canonical.length, match: 'script' };
  expect(resolution).toEqual({ hit: { passage: anchor, range } });
  const baseline = Array.from({ length: 40 }, (_, i) => row('ordinary-' + i, '之前。'));
  const { recalled, quoteRange } = applyOpenSeedQuote(baseline, resolution, new Set(), []);
  const result = compactCandidates(recalled, ['之前'], undefined, [], undefined, quoteRange);
  expect(recalled).toEqual([...baseline.slice(0,39), anchor]);
  expect(result.passages).toEqual([anchor, ...baseline.slice(0, 11)]);
  expect(result.input[0]!.text).toContain(canonical + '所问原文。');
  expect(result.input[0]!.text).toHaveLength(480);
  const window = result.windows[0]!;
  expect(text.slice(window.start, window.end)).toEqual(result.input[0]!.text);
  expect(applyOpenSeedQuote(baseline, resolution, new Set([anchor.id]), [])).toMatchObject({ recalled: baseline, seedQuote: { reason: 'excluded' } });
  expect(applyOpenSeedQuote(baseline, resolution, new Set(), [canonical])).toMatchObject({ recalled: baseline, seedQuote: { reason: 'excluded' } });
});

test.each(['prefix', 'suffix', 'split', 'overlong'] as const)('only a bounded occurrence can compete for a direct reading (%s)', async kind => {
  const scope = await resolveContentScope();
  const text = {
    prefix: '若' + canonical, suffix: canonical.slice(0, -1) + '者。',
    split: canonical.replace('，', '\n\n'), overlong: canonical.replace('，', ' '.repeat(100)),
  }[kind];
  const valid = row('valid', canonical), partial = row('partial', text);
  const spy = jest.mocked(corpus.flowCorpus);
  for (const order of [[valid, partial], [partial, valid]]) {
    spy.mockResolvedValue(order);
    expect(await readerQuotation(canonical, scope)).toMatchObject({ direct: { passage: valid, quote: canonical, quoteStart: 0 } });
  }
  const twice = row('twice', text + canonical);
  spy.mockResolvedValue([twice]);
  expect(await readerQuotation(canonical, scope)).toMatchObject({ direct: { passage: twice, quoteStart: text.length } });
  spy.mockResolvedValue([twice, valid]);
  expect(await resolveOpenSeedQuote(query, scope)).toEqual({ reason: 'ambiguous' });
});

test('abstains on duplicate positions, partial text, missing letters and reversed clauses', async () => {
  const spy = jest.mocked(corpus.flowCorpus);
  const scope = await resolveContentScope();
  spy.mockResolvedValueOnce([row('repeated', canonical + canonical)]);
  expect(await resolveOpenSeedQuote(query, scope)).toEqual({ reason: 'ambiguous' });
  spy.mockResolvedValueOnce([row('first', canonical), row('second', canonical)]);
  expect(await resolveOpenSeedQuote(query, scope)).toEqual({ reason: 'ambiguous' });
  spy.mockResolvedValueOnce([row('partial', '若' + canonical)]);
  expect(await resolveOpenSeedQuote(query, scope)).toEqual({ reason: 'unbounded' });
  spy.mockResolvedValue([row('complete', canonical)]);
  expect(await resolveOpenSeedQuote('「穷独善其身，达则兼善天下。」', scope)).toEqual({ reason: 'missing' });
  expect(await resolveOpenSeedQuote('「达则兼善天下，穷则独善其身。」', scope)).toEqual({ reason: 'missing' });
});

const poetryTest = process.getBuiltinModule?.('node:sqlite') ? test : test.skip;
poetryTest('uses only the enabled body index and detects duplicates across packs', async () => {
  const seed = '「问渠那得清如许？为有源头活水来。」接着想看水面';
  jest.mocked(corpus.flowCorpus).mockResolvedValue([]);
  const core = await resolveContentScope(), mixed = await resolveContentScope(['core','poetry']);
  expect(await resolveOpenSeedQuote(seed, core)).toEqual({ reason: 'missing' });
  const resolution = await resolveOpenSeedQuote(seed, mixed);
  expect(resolution).toMatchObject({ hit: { passage: { work: { packId: 'poetry' } }, range: { start: 17, end: 33 } } });
  const canonical = '問渠那得清如許？為有源頭活水來。';
  jest.mocked(corpus.flowCorpus).mockResolvedValue([row('duplicate', canonical)]);
  expect(await resolveOpenSeedQuote(seed, mixed)).toEqual({ reason: 'ambiguous' });
});

test('first opens preserve the exact seed for planning and generation, ordinary opens add no trace', async () => {
  const source = row('example', canonical + '所问原文。');
  jest.mocked(corpus.flowCorpus).mockResolvedValue([source]);
  const plan = { focus: '读引文前后的历史关系', terms: ['知止而后有定', '学而时习之'] };
  for (const seed of [query, '请想想怎样求学']) {
    const observer = jest.fn();
    jest.mocked(flowJson).mockResolvedValueOnce(plan).mockResolvedValueOnce({ frames: [] });
    await expect(runFlow({ op: 'open', seed, requestId: randomUUID() }, randomUUID(), new AbortController().signal, () => {}, undefined, observer))
      .rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
    expect(jest.mocked(flowJson).mock.calls.map(([, input]) => (input as { seed: string }).seed)).toEqual([seed, seed]);
    const snapshot = observer.mock.calls[0]![0];
    if (seed === query) {
      expect(snapshot.seedQuote).toMatchObject({ sourceId: source.id, start: 0, end: canonical.length });
      expect(snapshot.compact[0]).toMatchObject({ sourceId: source.id, start: 0, end: source.text.length });
      expect(snapshot.seedQuote).not.toHaveProperty('text');
    } else expect(snapshot.seedQuote).toBeUndefined();
    jest.clearAllMocks();
  }
});

test('restarting from a selected source word keeps the reader seed out of quote retrieval', async () => {
  const source = (await corpus.findFlowPassage('rysxguji-lunyu-1-1'))!;
  const quoteEnd = source.text.indexOf('。') + 1;
  const start = source.text.indexOf('学');
  jest.mocked(corpus.flowCorpus).mockResolvedValue([source]);
  jest.mocked(flowJson).mockResolvedValueOnce({ sense: '求学', direction: '理解怎样求学', terms: ['知止而后有定', '温故而知新'] })
    .mockResolvedValueOnce({ frames: [] });
  const observer = jest.fn();
  await expect(runFlow({ op: 'open', seed: query, requestId: randomUUID(),
    restartFrom: { sourceId: source.id, textHash: source.textHash, corpusVersion: source.corpusVersion, quoteStart: 0, quoteEnd },
    selection: { start, end: start + 1, textHash: source.textHash, corpusVersion: source.corpusVersion },
  }, randomUUID(), new AbortController().signal, () => {}, undefined, observer)).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(observer).toHaveBeenCalledTimes(1);
  expect(observer.mock.calls[0]![0]).not.toHaveProperty('seedQuote');
});

test('checks hidden core rows and Unicode punctuation before claiming a unique match', async () => {
  const scope = await resolveContentScope();
  const eligible = row('eligible', canonical);
  jest.mocked(corpus.flowCorpus).mockResolvedValue([eligible]);
  const raw = jest.mocked(corpus.flowRawCorpus);
  raw.mockResolvedValueOnce([eligible, { ...eligible, id: 'duplicate' }]);
  expect(await resolveOpenSeedQuote(query, scope)).toEqual({ reason: 'ambiguous' });
  const alternate = row('invalid-text', '。' + canonical.replace('，', '—'));
  raw.mockResolvedValueOnce([eligible, alternate]);
  expect(await resolveOpenSeedQuote(query, scope)).toEqual({ reason: 'ambiguous' });
  raw.mockResolvedValueOnce([alternate]);
  expect(await resolveOpenSeedQuote(query, scope)).toEqual({ reason: 'unavailable' });
});

test('next retains baseline retrieval even when its parent began with a verified quoted seed', async () => {
  const text = canonical + '所问原文。';
  const passage = row('open-quote-only', text);
  jest.mocked(corpus.flowCorpus).mockResolvedValue([passage]);
  const signal = new AbortController().signal, owner = randomUUID(), observer = jest.fn();
  const events: FlowEvent[] = [];
  const emit = (event: FlowEvent) => { events.push(event); };
  const terms = ['知止而后有定', '学而时习之'];
  jest.mocked(flowJson).mockResolvedValueOnce({ focus: '阅读邻文', terms })
    .mockResolvedValueOnce({ frames: [{ sourceId: passage.id, quote: '所问原文。', meaning: '', reflection: '解释邻文含义。', relevance: 0.95, anchors: [] }] });
  await runFlow({ op: 'open', seed: query, requestId: randomUUID() }, owner, signal, emit, undefined, observer);
  const done = events.at(-1);
  if (done?.type !== 'done') throw new Error('Missing completed open');
  expect(observer.mock.calls[0]![0].seedQuote).toMatchObject({ sourceId: passage.id });
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [] }).mockResolvedValueOnce({ frames: [] });
  const next = () => runFlow({ op: 'next', chainId: done.chain.chainId, cursor: done.chain.cursor!, requestId: randomUUID() },
    owner, signal, emit, undefined, observer);
  // Other sources still fit a second shortlist. Neither pass may pin the
  // seed again, and a second empty draft must end the automatic retry.
  await expect(next()).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(events.at(-1)).toBe(done);
  await next();
  expect(events.at(-1)).toMatchObject({ type: 'done', chain: { exhausted: true, frames: [] } });
  expect(observer).toHaveBeenCalledTimes(3);
  for (const [snapshot] of observer.mock.calls.slice(1)) {
    expect(snapshot).not.toHaveProperty('seedQuote');
    expect(snapshot.recalled.every((range: { sourceId: string }) => range.sourceId !== passage.id)).toBe(true);
  }
});

test('counts overlapping occurrences and does not join two passages', async () => {
  const scope = await resolveContentScope();
  const spy = jest.mocked(corpus.flowCorpus);
  spy.mockResolvedValueOnce([row('overlap', '甲乙甲乙甲乙甲。')]);
  expect(await resolveOpenSeedQuote('「甲乙甲乙甲」', scope)).toEqual({ reason: 'ambiguous' });
  spy.mockResolvedValueOnce([row('a', '甲乙甲。'), row('b', '乙甲。')]);
  expect(await resolveOpenSeedQuote('「甲乙甲乙甲」', scope)).toEqual({ reason: 'missing' });
});

test('the optional quotation path stays off without its explicit flag', async () => {
  delete process.env.FLOW_READER_QUOTATIONS;
  jest.mocked(corpus.flowCorpus).mockResolvedValue([row('match', canonical)]);
  jest.mocked(flowJson).mockResolvedValueOnce({ focus: '前文', terms: ['穷则独善其身', '达则兼善天下'] }).mockResolvedValueOnce({ frames: [] });
  const observer = jest.fn();
  await expect(runFlow({ op: 'open', seed: query, requestId: randomUUID() }, randomUUID(),
    new AbortController().signal, () => {}, undefined, observer)).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(observer.mock.calls[0]![0]).not.toHaveProperty('seedQuote');
});
