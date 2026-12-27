/** @jest-environment node */
import { randomUUID } from 'node:crypto';
import { resolveContentScope } from '@/lib/content/scope';
import { resetContentStore } from '@/lib/content/store';
import { FlowError, type FlowEvent } from '@/lib/flow/contracts';
import { flowJson } from '@/lib/flow/model';
import { withFlowModelBudget } from '@/lib/flow/model-budget';
import { readerQuotation } from '@/lib/flow/open-seed-quote';
import { reviewRelations } from '@/lib/flow/relations';
import { runFlow } from '@/lib/flow/service';

jest.mock('@/lib/flow/model', () => ({ flowJson: jest.fn(), flowModelConfig: () => ({ model: 'reader-test' }) }));
jest.mock('@/lib/flow/relations', () => ({ reviewRelations: jest.fn() }));

const flag = process.env.FLOW_READER_QUOTATIONS;
const seed = '學而不思則罔思而不學則殆';
const canonical = '学而不思，则罔；思而不学，则殆。';
const budget = { reserveModels: jest.fn(async () => {}), chargeModel: jest.fn(async () => {}) };
const signal = new AbortController().signal;
beforeEach(() => {
  delete process.env.FLOW_READER_QUOTATIONS;
  jest.resetAllMocks();
  jest.mocked(reviewRelations).mockImplementation(async frames => frames);
});
afterEach(() => {
  if (flag === undefined) delete process.env.FLOW_READER_QUOTATIONS;
  else process.env.FLOW_READER_QUOTATIONS = flag;
});
afterAll(resetContentStore);

test.each([seed, '「' + seed + '」', '学而不思则罔，思而不学则殆。'])('whole original %s arrives before prose and replays without a new hold', async input => {
  const owner = randomUUID(), request = { op: 'open' as const, requestId: randomUUID(), graph: true as const, seed: input };
  const events: FlowEvent[] = [], observer = jest.fn();
  const run = () => withFlowModelBudget(budget, () => runFlow(request, owner, signal, event => events.push(event), undefined, observer));
  jest.mocked(flowJson).mockImplementationOnce(async (_, prompt) => {
    if (events[0]?.type !== 'head') throw new Error('Expected a canonical head before generation');
    const frame = events[0].chain.frames[0]!;
    expect(frame).toMatchObject({ ready: false, quote: canonical, reflection: '', meaning: '', source: '论语' });
    expect(frame.fullText.slice(frame.quoteStart, frame.quoteEnd)).toBe(canonical);
    expect(prompt).toMatchObject({ seed: input, head: { sourceId: frame.sourceId, quote: canonical },
      candidates: [{ sourceId: frame.sourceId, text: expect.stringContaining(canonical) }] });
    return { frames: [{ sourceId: frame.sourceId, quote: canonical, meaning: '', reflection: '两种偏失各有缘由。', relevance: .99, anchors: [] }] };
  });
  await run();
  expect(budget.reserveModels).toHaveBeenCalledWith(2);
  expect(flowJson).toHaveBeenCalledTimes(1);
  expect(reviewRelations).toHaveBeenCalledTimes(1);
  expect(observer.mock.calls[0]![0].compact).toHaveLength(1);
  const done = events.at(-1);
  if (done?.type !== 'done' || events[0]?.type !== 'head') throw new Error('Missing completion');
  expect(done.chain.frames[0]).toMatchObject({ ready: true, quote: canonical, id: events[0].chain.frames[0]!.id });
  events.length = 0;
  await run();
  expect(events).toEqual([done]);
  expect(budget.reserveModels).toHaveBeenCalledTimes(1);
  expect(flowJson).toHaveBeenCalledTimes(1);
});

test.each([
  ['「學而不思則罔」的下句呢？', '思而不学，则殆。', false, false],
  ['请问，姑苏城外寒山寺，下一句是什么？', '夜半鐘聲到客船。', true, false],
  ['請問“野曠天低樹”的下一句怎麼寫？', '江清月近人。', true, false],
  ['春眠不觉晓 下半句', '處處聞啼鳥。', true, false],
  ['「思而不學則殆」的上一句呢？', '学而不思，则罔；', false, true],
  ['达则兼善天下上半句', '穷则独善其身，', false, true],
  ['“清泉石上流”前一句是什么', '明月松間照，', true, true],
  ['請問，江清月近人的上句怎麼寫？', '野曠天低樹，', true, true],
  ['夜半钟声到客船，上一句是？', '姑蘇城外寒山寺，', true, true],
] as const)('a literal neighbour request %s starts at the verified line', async (input, expected, poetry, previous) => {
  const events: FlowEvent[] = [], observer = jest.fn();
  jest.mocked(flowJson).mockImplementationOnce(async (_, prompt) => {
    if (events[0]?.type !== 'head') throw new Error('Missing head');
    const frame = events[0].chain.frames[0]!;
    expect(frame.fullText.slice(frame.quoteStart, frame.quoteEnd)).toBe(expected);
    expect(frame).toMatchObject({ quote: expected, ready: false, meaning: '', reflection: '' });
    const { seedQuote, focus } = observer.mock.calls[0]![0];
    if (previous) {
      expect(frame.quoteEnd).toBe(seedQuote.start);
      expect(focus).toContain('要找的上句');
      expect(focus).toContain('与下一句');
    } else {
      expect(frame.quoteStart).toBe(seedQuote.end);
      expect(focus).toContain('要找的下句');
    }
    expect(prompt).toMatchObject({ seed: input, candidates: [{ sourceId: frame.sourceId, text: expect.stringContaining(expected) }] });
    return { frames: [{ sourceId: frame.sourceId, quote: expected, meaning: '', reflection: '顺着前句，换个角度读下去。', relevance: .99, anchors: [] }] };
  });
  await withFlowModelBudget(budget, () => runFlow({ op: 'open', seed: input, graph: true, requestId: randomUUID(),
    ...(poetry ? { contentPacks: ['core', 'poetry'] as ('core' | 'poetry')[] } : {}) },
    randomUUID(), signal, event => events.push(event), undefined, observer));
  expect(events.at(-1)?.type).toBe('done');
  expect(budget.reserveModels).toHaveBeenCalledWith(2);
  expect(flowJson).toHaveBeenCalledTimes(1);
  expect(reviewRelations).toHaveBeenCalledTimes(1);
});

test.each([
  '「春眠不觉晓」的上一句是什么？', '「清泉石上流」上句是什么意思？', '「处处闻啼鸟」上一句与「花落知多少」的关系',
  '「清泉石上流」的上一句是什么？还有别篇吗？', '「学而不思则罔」的上句', '「学而时习之」上一句', '「处处闻啼鸟」\n上句',
  '「学而不思则罔」的下句对我有什么启发？', '如何看待「学而不思则罔」下一句？',
  '「学而不思则罔」的下句是什么，能比较别篇吗？', '「己所不欲，勿施于人」下一句是什么？',
  '「学而不思则罔」和「思而不学则殆」的下一句是什么？', '「疑是地上霜」下半句是什么？',
  '「野旷天低树」下一句是什么？\n请帮我写诗', '「春潮带雨晚来急」下一句是怎样写景的？',
  '「床前明月光，疑是地上霜」下一句是什么？', '「夜半钟声到客船」下一句是什么？',
])('ambiguous, missing, last or contextual lines keep the ordinary planner for %s', async input => {
  const mixed = await resolveContentScope(['core', 'poetry']);
  const result = await readerQuotation(input, mixed);
  expect(result.adjacent).toBeUndefined();
  expect(result.direct).toBeUndefined();
});

test('a next-line request cannot enable a missing poetry pack', async () => {
  const core = await resolveContentScope();
  expect((await readerQuotation('夜半钟声到客船，上一句', core)).adjacent).toBeUndefined();
  expect((await readerQuotation('姑苏城外寒山寺，下一句', core)).adjacent).toBeUndefined();
  expect(await readerQuotation('春眠不觉晓下一句', { ...core, unavailable: ['poetry'] })).toEqual({});
});

test('without quota even a matched line is not streamed', async () => {
  const emit = jest.fn();
  budget.reserveModels.mockRejectedValueOnce(new FlowError('BUDGET_REACHED', '今日已满', 429));
  await expect(withFlowModelBudget(budget, () => runFlow({ op: 'open', graph: true, requestId: randomUUID(), seed },
    randomUUID(), signal, emit))).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  expect(emit).not.toHaveBeenCalled();
  expect(flowJson).not.toHaveBeenCalled();
});

test('a declined gloss cannot replace the original or publish the draft', async () => {
  const events: FlowEvent[] = [];
  jest.mocked(flowJson).mockImplementationOnce(async () => {
    if (events[0]?.type !== 'head') throw new Error('Expected head');
    return { frames: [{ sourceId: events[0].chain.frames[0]!.sourceId, quote: canonical,
      meaning: '', reflection: '未核验的解释。', relevance: .99, anchors: [] }] };
  });
  jest.mocked(reviewRelations).mockResolvedValueOnce([]);
  await expect(runFlow({ op: 'open', graph: true, seed, requestId: randomUUID() }, randomUUID(), signal, event => events.push(event)))
    .rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(events.map(event => event.type)).toEqual(['head']);
  expect(JSON.stringify(events)).not.toContain('未核验');
});

test.each([
  '己所不欲，勿施于人', '知止而后有定', '穷则独善其', '如何看待挫折', '「学而不思则罔」与「思而不学则殆」',
  '学而不思则罔，思而不学则殆。请聊聊实践', '「学而不思则罔」的下句呢？', '学而不思则罔\n思而不学则殆',
])('does not preselect an ambiguous, partial, malformed or contextual input %s', async text => {
  expect((await readerQuotation(text, await resolveContentScope())).direct).toBeUndefined();
});

test('a question keeps the plan and retrieves the whole edition around the reference without pinning an answer', async () => {
  const events: FlowEvent[] = [], observer = jest.fn();
  const question = '「穷则独善其身，达则兼善天下」前文说到什么？';
  jest.mocked(flowJson).mockResolvedValueOnce({ focus: '读前文', terms: ['知止', '止于至善'] })
    .mockResolvedValueOnce({ frames: [] });
  await expect(withFlowModelBudget(budget, () => runFlow({ op: 'open', seed: question, graph: true, requestId: randomUUID() },
    randomUUID(), signal, event => events.push(event), undefined, observer))).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  const snapshot = observer.mock.calls[0]![0];
  expect(snapshot.force).toBeUndefined();
  expect(snapshot.seedQuote.sourceId).toBe(snapshot.compact[0].sourceId);
  expect(snapshot.seedQuote).not.toHaveProperty('text');
  expect(budget.reserveModels).toHaveBeenCalledWith(3);
  expect(events).toEqual([]);
});

test('one complete poetry line may include its short second half, only in an active pack', async () => {
  const core = await resolveContentScope(), mixed = await resolveContentScope(['core', 'poetry']);
  expect(await readerQuotation('春眠不觉晓', core)).toEqual({});
  expect(await readerQuotation(seed, { ...core, unavailable: ['poetry'] })).toEqual({});
  const { direct } = await readerQuotation('春眠不觉晓', mixed);
  expect(direct!.quote).toBe('春眠不覺曉，處處聞啼鳥。');
  expect(direct!.passage.text.slice(direct!.range.start, direct!.range.end)).toBe('春眠不覺曉，');
});

test('a single different glyph recovers a comparison, never an asserted correction or a pinned quote', async () => {
  const mixed = await resolveContentScope(['core', 'poetry']);
  const remembered = '床前明月光，疑是地上霜';
  const { direct, comparison } = await readerQuotation(remembered, mixed);
  expect(direct).toBeUndefined();
  expect(comparison?.phrase).toBe('牀前看月光，疑是地上霜');
  expect(comparison?.whole).toBe(true);
  expect((await readerQuotation('「' + remembered + '」里写到什么？', mixed)).comparison?.whole).toBe(false);
  expect(await readerQuotation(remembered, await resolveContentScope())).toEqual({});
  expect(await readerQuotation('床前明月光，疑是天上霜', mixed)).toEqual({});
  expect(await readerQuotation('床前明月光', mixed)).toEqual({});
  const events: FlowEvent[] = [];
  expect(comparison?.pair).toEqual(['牀前看月光', '疑是地上霜']);
  const other = await readerQuotation('姑苏城外寒山寺，夜半钟声到渔船。', mixed);
  expect(other.comparison?.pair).toEqual(['姑蘇城外寒山寺', '夜半鐘聲到客船']);
  expect(other.direct).toBeUndefined();
  expect((await readerQuotation('床前明月光疑是地上霜', mixed)).comparison?.pair).toBeUndefined();
  const observer = jest.fn();
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [] });
  await expect(withFlowModelBudget(budget, () => runFlow({ op: 'open', graph: true, seed: remembered,
    contentPacks: ['core', 'poetry'], requestId: randomUUID() }, randomUUID(), signal,
    event => events.push(event), undefined, observer))).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(budget.reserveModels).toHaveBeenCalledWith(2);
  expect(flowJson).toHaveBeenCalledTimes(1);
  expect(observer.mock.calls[0]![0].force).toBeUndefined();
  expect(observer.mock.calls[0]![0].compact).toHaveLength(1);
  expect(events).toEqual([]);
  expect(flowJson).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({
    head: null, focus: expect.stringContaining('一字之别'), comparison: { sourceId: comparison!.passage.id, phrase: comparison!.phrase },
  }), signal);
});

test('a declined comparison cannot reveal the close original and a related question still plans', async () => {
  const seed = '床前明月光，疑是地上霜';
  const mixed = await resolveContentScope(['core', 'poetry']);
  const { comparison } = await readerQuotation(seed, mixed);
  const request = { op: 'open' as const, graph: true as const, seed, contentPacks: mixed.packIds, requestId: randomUUID() };
  const events: FlowEvent[] = [];
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ sourceId: comparison!.passage.id, quote: comparison!.phrase,
    meaning: '', reflection: '这联的看字值得留意。', anchors: [], relevance: .99 }] });
  jest.mocked(reviewRelations).mockResolvedValueOnce([]);
  await expect(runFlow(request, randomUUID(), signal, e => events.push(e))).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(reviewRelations).toHaveBeenCalledTimes(1);
  expect(events).toEqual([]);
  const question = '「' + seed + '」里的月光和霜有何关联？';
  jest.mocked(flowJson).mockResolvedValueOnce({ focus: '辨别异文', terms: ['明月', '故乡'] })
    .mockResolvedValueOnce({ frames: [] });
  await expect(withFlowModelBudget(budget, () => runFlow({ ...request, seed: question, requestId: randomUUID() },
    randomUUID(), signal, e => events.push(e)))).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(budget.reserveModels).toHaveBeenCalledWith(3);
  expect(events).toEqual([]);
});

test('the runtime opt-out keeps seeded web openings on the full path', async () => {
  process.env.FLOW_READER_QUOTATIONS = '0';
  const emit = jest.fn(), observer = jest.fn();
  jest.mocked(flowJson).mockResolvedValueOnce({ focus: '平衡学与思', terms: ['学而不思', '思而不学'] })
    .mockResolvedValueOnce({ frames: [] });
  await expect(runFlow({ op: 'open', graph: true, seed, requestId: randomUUID() }, randomUUID(), signal, emit, undefined, observer))
    .rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(emit).not.toHaveBeenCalled();
  expect(observer.mock.calls[0]![0].seedQuote).toBeUndefined();
});
