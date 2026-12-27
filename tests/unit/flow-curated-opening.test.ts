/** @jest-environment node */
import { randomUUID } from 'node:crypto';
import { flowCorpus } from '@/lib/flow/candidates';
import { runFlow } from '@/lib/flow/service';
import { OPENING_QUOTE } from '@/lib/flow/opening';
import { openingLink } from '@/lib/flow/curated-opening';
import { withFlowModelBudget } from '@/lib/flow/model-budget';
import { flowJson } from '@/lib/flow/model';
import { reviewRelations } from '@/lib/flow/relations';
import { FlowError, type FlowEvent, type FlowRequest } from '@/lib/flow/contracts';

jest.mock('@/lib/flow/model', () => ({ flowJson: jest.fn(), flowModelConfig: () => ({ model: 'opening-test' }) }));
jest.mock('@/lib/flow/relations', () => ({ reviewRelations: jest.fn() }));
const budget = { reserveModels: jest.fn(async () => {}), chargeModel: jest.fn(async () => {}) };
const signal = new AbortController().signal;
const open = (owner: string, requestId = randomUUID()) => {
  const events: FlowEvent[] = [];
  return withFlowModelBudget(budget, async () => {
    await runFlow({ op: 'open', requestId, seed: '', graph: true, contentPacks: ['core'] }, owner, signal, event => events.push(event));
    const done = events.at(-1);
    if (done?.type !== 'done') throw new Error('Missing opening');
    return done.chain;
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(reviewRelations).mockImplementation(async frames => frames);
});

test('fresh graph opening is exact, ready, replayable and does not reserve or call a model', async () => {
  const owner = randomUUID(), request = randomUUID();
  const chain = await open(owner, request), frame = chain.frames[0]!;
  expect(chain).toMatchObject({ kind: 'remote', seed: '', graph: true, exhausted: false });
  expect(chain.cursor).toBeTruthy();
  expect(frame).toMatchObject({ quote: OPENING_QUOTE, provenance: 'curated', ready: true, quoteStart: 0, quoteEnd: OPENING_QUOTE.length });
  expect(frame.reflectionSpans.map(s => s.text).join('')).toEqual(frame.reflection);
  expect(frame.textBreaks?.reflection.at(-1)).toBe(frame.reflection.length);
  expect(frame.fullText.slice(frame.quoteStart, frame.quoteEnd)).toBe(OPENING_QUOTE);
  expect(await open(owner, request)).toEqual(chain);
  expect((await open(randomUUID(), request)).chainId).not.toEqual(chain.chainId);
  expect(budget.reserveModels).not.toHaveBeenCalled();
  expect(flowJson).not.toHaveBeenCalled();
  expect(reviewRelations).not.toHaveBeenCalled();
});

test.each([0,1,5,7,11,13,17,19,23,25,29])('word at %i delivers a verified passage before generation and still reviews the gloss', async start => {
  const owner = randomUUID(), chain = await open(owner), frame = chain.frames[0]!;
  const request: FlowRequest = { requestId: randomUUID(), op: 'branch', chainId: chain.chainId, fromFrameId: frame.id,
    graph: true, selection: { start, end: start + 1, textHash: frame.textHash, corpusVersion: frame.corpusVersion } };
  const events: FlowEvent[] = [];
  jest.mocked(flowJson).mockImplementationOnce(async (_system, input) => {
    const early = events[0];
    if (early?.type !== 'head') throw new Error('No verified quotation before generation');
    const first = early.chain.frames[0]!;
    expect(first).toMatchObject({ provenance: 'curated', ready: false, reflection: '', meaning: '' });
    expect(first.fullText.slice(first.quoteStart, first.quoteEnd)).toBe(first.quote);
    expect(input).toMatchObject({ head: { sourceId: first.sourceId, quote: first.quote },
      candidates: [{ sourceId: first.sourceId, text: expect.stringContaining(first.quote) }] });
    return { frames: [{ sourceId: first.sourceId, quote: first.quote, reflection: '读这里的先后关系。', meaning: '', relevance: .95, anchors: [] }] };
  });
  await withFlowModelBudget(budget, () => runFlow(request, owner, signal, event => events.push(event)));
  const done = events.at(-1), head = events[0];
  if (done?.type !== 'done' || head?.type !== 'head') throw new Error('Missing completion');
  expect(done.chain.frames[0]).toMatchObject({ id: head.chain.frames[0]!.id, quote: head.chain.frames[0]!.quote, ready: true });
  expect(budget.reserveModels).toHaveBeenCalledWith(2);
  expect(flowJson).toHaveBeenCalledTimes(1);
  expect(reviewRelations).toHaveBeenCalledTimes(1);
  expect(reviewRelations).toHaveBeenCalledWith(expect.anything(), '', expect.any(String), expect.anything(), signal,
    expect.objectContaining({ word: OPENING_QUOTE[start], surface: 'quote' }), expect.any(Function), expect.anything(), false);
});

test('the opening cursor follows the actual next sentence without waiting for a model', async () => {
  const owner = randomUUID(), chain = await open(owner), events: FlowEvent[] = [];
  await withFlowModelBudget(budget, () => runFlow({ op: 'next', requestId: randomUUID(), chainId: chain.chainId,
    cursor: chain.cursor!, graph: true }, owner, signal, event => events.push(event)));
  const last = events.at(-1);
  if (last?.type !== 'done') throw new Error('Missing continuation');
  expect(last.chain.chainId).toBe(chain.chainId);
  expect(last.chain.cursor).not.toBe(chain.cursor);
  expect(last.chain.frames[0]).toMatchObject({ ordinal: 2, ready: true });
  expect(last.chain.frames[0]!.quote).toBe('物有本末，事有终始。知所先后，则近道矣。');
  expect(reviewRelations).not.toHaveBeenCalled();
  expect(budget.reserveModels).not.toHaveBeenCalled();
});

test('missing or stale sources cannot pin a quotation, and ordinary words still plan', async () => {
  const owner = randomUUID(), chain = await open(owner), frame = chain.frames[0]!;
  const rows = await flowCorpus(), word = { id: 'text:11:12', start: 11, end: 12, label: '静' };
  const { anchor } = openingLink(frame, word, rows)!;
  expect(openingLink(frame, word, rows.filter(row => row.id !== anchor.target.sourceId))).toBeUndefined();
  expect(openingLink({ ...frame, textHash: 'changed' }, word, rows)).toBeUndefined();
  jest.mocked(flowJson).mockRejectedValueOnce(new Error('planner'));
  await expect(withFlowModelBudget(budget, () => runFlow({ op: 'branch', requestId: randomUUID(), chainId: chain.chainId, fromFrameId: frame.id,
    selection: { start: 10, end: 11, textHash: frame.textHash, corpusVersion: frame.corpusVersion } }, owner, signal, () => {})))
    .rejects.toThrow('planner');
  expect(budget.reserveModels).toHaveBeenCalledWith(3);
});

test('a rejected explanation never publishes unreviewed text after an editorial head', async () => {
  const owner = randomUUID(), chain = await open(owner), frame = chain.frames[0]!;
  const request: FlowRequest = { requestId: randomUUID(), op: 'branch', chainId: chain.chainId, fromFrameId: frame.id,
    graph: true, selection: { start: 11, end: 12, textHash: frame.textHash, corpusVersion: frame.corpusVersion } };
  const events: FlowEvent[] = [];
  jest.mocked(flowJson).mockImplementationOnce(async () => {
    const head = events[0];
    if (head?.type !== 'head') throw new Error('Missing verified head');
    const { quote, sourceId } = head.chain.frames[0]!;
    return { frames: [{ sourceId, quote, reflection: '这段没有核验。', meaning: '', relevance: .95, anchors: [] }] };
  });
  jest.mocked(reviewRelations).mockResolvedValueOnce([]);
  await expect(runFlow(request, owner, signal, event => events.push(event))).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(events.map(event => event.type)).toEqual(['head']);
  expect(JSON.stringify(events)).not.toContain('这段没有核验');
});

test('a change of reading scope does not force the default edition’s links', async () => {
  const owner = randomUUID(), chain = await open(owner), frame = chain.frames[0]!;
  jest.mocked(flowJson).mockRejectedValueOnce(new Error('planner'));
  await expect(withFlowModelBudget(budget, () => runFlow({ op: 'branch', requestId: randomUUID(), chainId: chain.chainId,
    contentPacks: ['core', 'poetry'], fromFrameId: frame.id,
    selection: { start: 11, end: 12, textHash: frame.textHash, corpusVersion: frame.corpusVersion } }, owner, signal, () => {})))
    .rejects.toThrow('planner');
  expect(budget.reserveModels).toHaveBeenCalledWith(3);
});


test.each([true, false])('a broken stream after settled prose rechecks only that text, accepted=%s', async accepted => {
  const owner = randomUUID(), chain = await open(owner), frame = chain.frames[0]!;
  const request: FlowRequest = { requestId: randomUUID(), op: 'branch', chainId: chain.chainId, fromFrameId: frame.id,
    graph: true, selection: { start: 11, end: 12, textHash: frame.textHash, corpusVersion: frame.corpusVersion } };
  const events: FlowEvent[] = [];
  jest.mocked(flowJson).mockImplementationOnce(async (_system, input) => ({
    frames: [{ ...(input as { head: object }).head, reflection: '先看这句话。', meaning: '', relevance: .96, anchors: [] }],
  }));
  const line = '静时也能听见心里的动静。';
  jest.mocked(reviewRelations).mockImplementationOnce(async (frames, _seed, _focus, _rows, _signal, _context, publish) => {
    await publish!({ ...frames[0]!, ready: false, meaning: '', reflection: line, settled: { meaning: true, reflection: true } });
    throw new FlowError('MODEL_INVALID', 'invalid stream', 502);
  }).mockImplementationOnce(async (frames, _seed, _focus, _rows, _signal, _context, publish) => {
    expect(publish).toBeUndefined();
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ ready: true, reflection: line, settled: { meaning: true, reflection: true } });
    return accepted ? frames : [];
  });
  const running = withFlowModelBudget(budget, () => runFlow(request, owner, signal, e => events.push(e)));
  if (accepted) {
    await running;
    const end = events.at(-1), first = events[0];
    if (end?.type !== 'done' || first?.type !== 'head') throw new Error('Missing completion');
    expect(end.chain.frames[0]).toMatchObject({ id: first.chain.frames[0]!.id, ready: true, reflection: line });
  } else {
    await expect(running).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
    expect(events.some(e => e.type === 'frame' || e.type === 'done')).toBe(false);
  }
  expect(budget.reserveModels.mock.calls).toEqual([[2], [1]]);
  expect(reviewRelations).toHaveBeenCalledTimes(2);
  expect(flowJson).toHaveBeenCalledTimes(1);
});

test.each([0, 1, 5, 11, 17, 23, 29])('a declined daily hold at %i keeps the exact pinned reading and a usable cursor', async start => {
  const owner = randomUUID(), chain = await open(owner), frame = chain.frames[0]!;
  const word = { id: 'text:' + start + ':' + (start + 1), start, end: start + 1, label: frame.quote[start]! };
  const expected = openingLink(frame, word, await flowCorpus())!.anchor.target;
  const input: FlowRequest = { requestId: randomUUID(), op: 'branch', chainId: chain.chainId, fromFrameId: frame.id,
    graph: true, selection: { start, end: start + 1, textHash: frame.textHash, corpusVersion: frame.corpusVersion } };
  budget.reserveModels.mockRejectedValueOnce(new FlowError('BUDGET_REACHED', '额度不足', 429));
  const events: FlowEvent[] = [];
  const read = (request: FlowRequest) => withFlowModelBudget(budget, () => runFlow(request, owner, signal, e => events.push(e)));
  await read(input);
  const done = events.at(-1);
  if (done?.type !== 'done') throw new Error('Missing editorial completion');
  expect(done.chain.frames).toHaveLength(1);
  expect(done.chain.frames[0]).toMatchObject({ quote: expected.quote, sourceId: expected.sourceId,
    provenance: 'curated', ready: true, reflection: expect.stringMatching(/./), meaning: expect.stringMatching(/./) });
  await read(input);
  expect(events.at(-1)).toEqual(done);
  await read({ op: 'next', requestId: randomUUID(), chainId: done.chain.chainId, cursor: done.chain.cursor!, graph: true });
  expect(events.at(-1)).toMatchObject({ type: 'done', chain: { frames: expect.arrayContaining([expect.objectContaining({ ordinal: 2 })]) } });
  expect(budget.reserveModels).toHaveBeenCalledTimes(1);
  expect(flowJson).not.toHaveBeenCalled();
  expect(reviewRelations).not.toHaveBeenCalled();
});
