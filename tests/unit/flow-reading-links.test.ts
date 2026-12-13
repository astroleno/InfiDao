/** @jest-environment node */
import { randomUUID } from 'node:crypto';
import { flowCorpus } from '@/lib/flow/candidates';
import { runFlow } from '@/lib/flow/service';
import { classicalBreaks } from '@/lib/flow/lexemes';
import { linkedPassages, readingLinks, linkedReading } from '@/lib/flow/reading-links';
import { followWord, contextForTurn } from '@/lib/flow/reading-history';
import { flowJson } from '@/lib/flow/model';
import { reviewRelations } from '@/lib/flow/relations';
import type { StoredChain } from '@/lib/flow/session-store';
import type { FlowChain, FlowEvent, FlowFrame, FlowRequest } from '@/lib/flow/contracts';
const { ranges } = require('../../shared/flow/classic-text') as {
  ranges(frame: FlowFrame): { text: string; start: number; end: number }[];
};

jest.mock('@/lib/flow/model', () => ({ flowJson: jest.fn(), flowModelConfig: () => ({ model: 'reading-test' }) }));
jest.mock('@/lib/flow/relations', () => ({ reviewRelations: jest.fn() }));

type Name = keyof typeof linkedPassages;
async function checked(name: Name) {
  const [id, quote] = linkedPassages[name];
  const source = (await flowCorpus()).find(row => row.id === 'rysxguji-' + id)!;
  const start = source.text.indexOf(quote);
  expect(start).toBeGreaterThanOrEqual(0);
  return { id: randomUUID(), ordinal: 1, ready: true, quote, quoteStart: start, quoteEnd: start + quote.length,
    fullText: source.text, lexicalBreaks: classicalBreaks(source.text, (source as { lexicalBreaks?: number[] }).lexicalBreaks),
    source: source.source, sourceId: source.id, textHash: source.textHash, corpusVersion: source.corpusVersion,
    chapterLabel: source.chapter, meaning: '', reflection: '', reflectionSpans: [], anchors: [], provenance: 'curated' } as FlowFrame;
}
const visible = (frame: FlowFrame) => ranges(frame).filter(r => r.start >= frame.quoteStart && r.end <= frame.quoteEnd);

test('every editorial direction has a real clickable word, exact target and distinct transition', async () => {
  const rows = await flowCorpus();
  for (const name of Object.keys(linkedPassages) as Name[]) await checked(name);
  for (const [from, labels, to, reflection] of readingLinks) {
    const frame = await checked(from);
    const reached = visible(frame).filter(w => labels.split('|').includes(w.text))
      .map(w => linkedReading(frame, { ...w, label: w.text }, [], rows));
    expect({ from, labels, to, reached: reached.some(link => link?.quote === linkedPassages[to][1] && link.reflection === reflection) })
      .toEqual({ from, labels, to, reached: true });
  }
  expect(new Set(readingLinks.map(l => l[3])).size).toEqual(readingLinks.length);
});

test('no shortcut on a stale text, outside the selected passage, an unfinished source or a visited target', async () => {
  const rows = await flowCorpus(), frame = await checked('still');
  const word = { ...visible(frame).find(w => w.text === '动')!, label: '动' };
  expect(linkedReading(frame, word, [], rows)?.quote).toBe(linkedPassages.music[1]);
  expect(linkedReading(frame, word, [linkedPassages.music[1]], rows)).toBeUndefined();
  expect(linkedReading(frame, { ...word, start: 0, end: 1 }, [], rows)).toBeUndefined();
  expect(linkedReading({ ...frame, textHash: 'changed' }, word, [], rows)).toBeUndefined();
  expect(linkedReading({ ...frame, ready: false }, word, [], rows)).toBeUndefined();
});

test('a long walk can turn at an earlier line without inheriting the unread future', async () => {
  const owner = randomUUID();
  jest.mocked(reviewRelations).mockImplementation(async frames => frames);
  jest.mocked(flowJson).mockImplementationOnce(async (_system, input) => ({
    frames: [{ ...(input as { head: object }).head, meaning: '', reflection: '心在动，何以又说静？', relevance: .98, anchors: [] }],
  }));
  async function read(input: Omit<FlowRequest, 'requestId'>) {
    const events: FlowEvent[] = [];
    await runFlow({ ...input, requestId: randomUUID(), graph: true, contentPacks: ['core'] }, owner,
      new AbortController().signal, event => events.push(event));
    const done = events.at(-1);
    if (done?.type !== 'done') throw new Error('No completed reading');
    return done.chain;
  }
  const tap = (chain: FlowChain, label: string) => {
    const frame = chain.frames[0]!, token = visible(frame).find(w => w.text === label);
    if (!token) throw new Error('No ' + label + ' in ' + frame.quote);
    return read({ op: 'branch', chainId: chain.chainId, fromFrameId: frame.id,
      selection: { start: token.start, end: token.end, textHash: frame.textHash, corpusVersion: frame.corpusVersion } });
  };
  const start = await tap(await read({ op: 'open', seed: '' }), '静');
  expect(start.frames[0]!.quote).toBe(linkedPassages.still[1]);
  let chain = start;
  const route: Name[] = ['empty', 'balance', 'enough', 'ask', 'bell', 'music', 'bird', 'guest', 'friends', 'alone',
    'candid', 'advice', 'dissent', 'teacher'];
  for (let index = 0; index < route.length; index += 6) {
    const step = { op: 'next' as const, chainId: chain.chainId, cursor: chain.cursor! };
    chain = await read(step);
    expect(chain.frames).toHaveLength(Math.min(6, route.length - index));
    for (const [offset, frame] of chain.frames.entries()) {
      expect(frame).toMatchObject({ ready: true, provenance: 'curated', ordinal: index + 2 + offset,
        quote: linkedPassages[route[index + offset]!][1] });
    }
    if (!index) expect(await read(step)).toEqual(chain);
  }
  const turn = await tap(start, '动');
  expect(turn.frames[0]?.quote).toBe(linkedPassages.music[1]);
  expect(turn.frames).toHaveLength(1);
  const birds = await tap(turn, '声');
  expect(birds.frames[0]?.quote).toBe(linkedPassages.bird[1]);
  expect((await tap(birds, '友')).frames[0]?.quote).toBe(linkedPassages.friends[1]);
  expect(flowJson).toHaveBeenCalledTimes(1);
  expect(reviewRelations).toHaveBeenCalledTimes(1);
});

test('only deliberate turns add words and the opening angle returns occasionally without passing through the seed', () => {
  const state = { chain: { seed: '私人的原话', focus: '怎样看待得失', parentChainId: null } } as StoredChain;
  state.trail = followWord(state, '得');
  state.readingContext = { word: '得', surface: 'quote', source: '大学', quote: '虑而后能得', before: '', after: '' };
  for (const w of '静思友声动乐问') state.trail = followWord(state, w);
  expect(state.trail.words.join('')).toBe('思友声动乐问');
  expect(contextForTurn(state, false, 4)?.trail?.firstFocus).toBeUndefined();
  expect(contextForTurn(state, true, 4)?.trail?.firstFocus).toBe('怎样看待得失');
  expect(JSON.stringify(contextForTurn(state, true, 4))).not.toContain('私人的原话');
  expect(contextForTurn(state, true, 5)?.trail?.firstFocus).toBeUndefined();
});

test('one opening and four passive reads reach 23 different originals within the production request limit', async () => {
  const owner = randomUUID(), frames: FlowFrame[] = [];
  let current: FlowChain | undefined;
  for (let i = 0; i < 5; i++) {
    const step: FlowRequest = current
      ? { op: 'next', requestId: randomUUID(), chainId: current.chainId, cursor: current.cursor, graph: true, prefetch: true }
      : { op: 'open', requestId: randomUUID(), graph: true, seed: '' };
    const events: FlowEvent[] = [];
    await runFlow(step, owner, new AbortController().signal, e => events.push(e));
    const done = events.at(-1);
    if (done?.type !== 'done') throw new Error('No completion');
    current = done.chain;
    frames.push(...current.frames);
  }
  expect(frames).toHaveLength(23);
  expect(new Set(frames.map(f => f.quote)).size).toBe(frames.length);
  expect(frames.every((f, i) => f.ready && f.ordinal === i + 1 && f.provenance === 'curated')).toBe(true);
  const water = frames[7]!, token = visible(water).find(w => w.text === '静')!;
  const events: FlowEvent[] = [];
  await runFlow({ op: 'branch', requestId: randomUUID(), chainId: current!.chainId, graph: true, fromFrameId: water.id,
    selection: { textHash: water.textHash, corpusVersion: water.corpusVersion, start: token.start, end: token.end } },
    owner, new AbortController().signal, e => events.push(e));
  const done = events.at(-1);
  if (done?.type !== 'done') throw new Error('No branch');
  expect(done.chain.frames.map(f => f.quote)).toEqual([linkedPassages.still[1]]);
});
