/** @jest-environment node */
import { randomUUID } from 'node:crypto';
import { supportedCitations } from '@/lib/flow/relation-evidence';
import { glossEvidence } from '@/lib/flow/gloss-evidence';
import { flowCorpus } from '@/lib/flow/candidates';
import { runFlow } from '@/lib/flow/service';
import { loadedContinuation, streamEntries } from '@/lib/flow-browser/continuity';
import type { FlowPathRecord } from '@/lib/flow-browser/storage';
import { classicalBreaks } from '@/lib/flow/lexemes';
import { linkedPassages, readingLinks, linkedReading } from '@/lib/flow/reading-links';
import { branchLinks } from '@/lib/flow/reading-links-branches';
import { followWord, contextForTurn } from '@/lib/flow/reading-history';
import { withFlowModelBudget } from '@/lib/flow/model-budget';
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

test('every citation in a comparison belongs to one of the two displayed excerpts', () => {
  for (const [from, , to, , description] of [...readingLinks, ...branchLinks]) {
    const sources = [linkedPassages[from][1], linkedPassages[to][1]];
    expect({ from, to, supported: supportedCitations(description, sources) }).toEqual({ from, to, supported: true });
  }
});

test('every editorial direction has a real clickable word, exact target and distinct transition', async () => {
  const rows = await flowCorpus();
  for (const name of Object.keys(linkedPassages) as Name[]) await checked(name);
  for (const [from, labels, to, reflection, description, type, topic] of readingLinks) {
    const frame = await checked(from);
    const reached = visible(frame).filter(w => labels.split('|').includes(w.text))
      .map(w => linkedReading(frame, { ...w, label: w.text }, [], rows));
    expect(reached.find(link => link?.reflection === reflection)?.knowledge).toEqual({ topics: [topic], relation: { type, description } });
    expect(description).not.toBe(reflection);
    expect(description.length).toBeGreaterThan(14);
    expect(description.length).toBeLessThanOrEqual(60);
    expect({ from, labels, to, reached: reached.some(link => link?.quote === linkedPassages[to][1] && link.reflection === reflection) })
      .toEqual({ from, labels, to, reached: true });
  }
  expect(new Set(readingLinks.map(l => l[3])).size).toEqual(readingLinks.length);
  expect(new Set(readingLinks.map(l => l[4])).size).toEqual(readingLinks.length);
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
    'candid', 'advice', 'dissent', 'teacher', 'eager', 'corner'];
  for (let index = 0; index < route.length; index += 16) {
    const step = { op: 'next' as const, chainId: chain.chainId, cursor: chain.cursor! };
    chain = await read(step);
    expect(chain.frames).toHaveLength(Math.min(16, route.length - index));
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

test('six requests retain the first 63 readings and carry the opening to 80 without model calls', async () => {
  const budget = { reserveModels: jest.fn(async () => { throw new Error('unexpected hold'); }), chargeModel: jest.fn() };
  const owner = randomUUID(), frames: FlowFrame[] = [];
  let current: FlowChain | undefined;
  for (let i = 0; i < 6; i++) {
    const step: FlowRequest = current
      ? { op: 'next', requestId: randomUUID(), chainId: current.chainId, cursor: current.cursor, graph: true, prefetch: true }
      : { op: 'open', requestId: randomUUID(), graph: true, seed: '' };
    const events: FlowEvent[] = [];
    await withFlowModelBudget(budget, () => runFlow(step, owner, new AbortController().signal, e => events.push(e)));
    const done = events.at(-1);
    if (done?.type !== 'done') throw new Error('No completion');
    if (i) expect(events.map(e => e.type)).toEqual(['done']);
    current = done.chain;
    frames.push(...current.frames);
  }
  expect(frames.length).toBe(80);
  expect(frames.slice(22, 26).map(f => f.quote)).toEqual([
    linkedPassages.teacher[1], linkedPassages.eager[1], linkedPassages.corner[1], linkedPassages.guide[1],
  ]);
  expect(frames.slice(62).map(frame => frame.quote)).toEqual(([
    'assist', 'steps', 'ripples', 'present', 'shao', 'dance', 'forget', 'age', 'measure',
    'harmony', 'limits', 'rest', 'plan', 'act', 'promise', 'discern', 'mind', 'night',
  ] as Name[]).map(name => linkedPassages[name][1]));
  expect(budget.reserveModels).not.toHaveBeenCalled();
  expect(new Set(frames.map(f => f.quote)).size).toBe(frames.length);
  expect(frames.every((f, i) => f.ready && f.ordinal === i + 1 && f.provenance === 'curated')).toBe(true);
  const leaf = { pathId: 'walk', chain: { ...current, frames } } as FlowPathRecord;
  const entries = streamEntries([leaf]);
  const choose = (index: number, label: string) => {
    const frame = frames[index]!, { start, end } = visible(frame).find(w => w.text === label)!;
    return { pathId: leaf.pathId, frameId: frame.id, label, anchorId: `text:${start}:${end}`,
      selection: { start, end, textHash: frame.textHash, corpusVersion: frame.corpusVersion } };
  };
  for (const [index, source] of entries.slice(0, -1).entries()) {
    const next = entries[index + 1]!;
    expect(next.frame.knowledge?.relation.description).toBeTruthy();
    const words = visible(source.frame).filter(w => next.frame.continuation?.labels.includes(w.text));
    expect(words.length).toBeGreaterThan(0);
    for (const word of words) {
      expect(loadedContinuation(entries, source, choose(index, word.text), leaf)).toBe(next);
      expect(linkedReading(source.frame, { ...word, label: word.text }, frames.slice(0, index + 1).map(f => f.quote),
        await flowCorpus())?.reflection).toBe(next.frame.reflection);
    }
  }
  const end = entries[2]!, click = choose(2, '克');
  for (const other of [choose(2, '鲜'), { ...click, anchorId: 'legacy' },
    { ...click, selection: { ...click.selection, textHash: 'old' } },
    { ...click, selection: { ...click.selection, surface: 'meaning' as const, surfaceText: '克' } }]) {
    expect(loadedContinuation(entries, end, other, leaf)).toBeUndefined();
  }
  expect(loadedContinuation(entries, end, click, { ...leaf, pathId: 'child' })).toBeUndefined();
  expect(loadedContinuation(entries, end, click, { ...leaf, chain: { ...leaf.chain, seed: '我的问题' } })).toBeUndefined();
  expect(loadedContinuation([end, entries[4]!], end, click, leaf)).toBeUndefined();
  // The end of this walk points back at a much earlier reading. It must
  // yield to ordinary continuation, not loop after the 64-node window.
  const after = jest.fn(async () => { throw new Error('walk complete'); });
  await expect(withFlowModelBudget({ reserveModels: after, chargeModel: jest.fn() }, () => runFlow({
    op: 'next', requestId: randomUUID(), chainId: current!.chainId, graph: true, cursor: current!.cursor!,
  }, owner, new AbortController().signal, () => {}))).rejects.toThrow('walk complete');
  expect(after).toHaveBeenCalledTimes(1);
  const water = frames[7]!, token = visible(water).find(w => w.text === '静')!;
  const events: FlowEvent[] = [];
  await runFlow({ op: 'branch', requestId: randomUUID(), chainId: current!.chainId, graph: true, fromFrameId: water.id,
    selection: { textHash: water.textHash, corpusVersion: water.corpusVersion, start: token.start, end: token.end } },
    owner, new AbortController().signal, e => events.push(e));
  const done = events.at(-1);
  if (done?.type !== 'done') throw new Error('No branch');
  expect(done.chain.frames.map(f => f.quote)).toEqual([linkedPassages.still[1]]);

  // This tap goes back to no. 8 after 80 have loaded. No. 4 is already
  // read there, but no. 65 and no. 30 still belong to the unchosen future.
  let source = water, parent = current!;
  for (const [label, index] of [['水', 64], ['澜', 29]] as const) {
    const turn: FlowEvent[] = [];
    const { start, end } = visible(source).find(item => item.text === label)!;
    await withFlowModelBudget(budget, () => runFlow({
      op: 'branch', requestId: randomUUID(), chainId: parent.chainId, graph: true, fromFrameId: source.id,
      selection: { textHash: source.textHash, corpusVersion: source.corpusVersion, start, end },
    }, owner, new AbortController().signal, event => turn.push(event)));
    const last = turn.at(-1);
    if (last?.type !== 'done') throw new Error('No earlier turn');
    expect(last.chain.frames.map(f => f.quote)).toEqual([frames[index]!.quote]);
    parent = last.chain;
    source = last.chain.frames[0]!;
  }
  expect(budget.reserveModels).not.toHaveBeenCalled();
});

test.each([
  ['assist', '达', 'steps'], ['steps', '之道', 'ripples'], ['ripples', '观', 'present'],
  ['limits', '行', 'rest'], ['rest', '语', 'plan'], ['promise', '义', 'discern'], ['discern', '慎思', 'mind'],
  ['end', '靡', 'basket'], ['end', '鲜', 'basket'], ['spring', '混混', 'ripples'], ['spring', '科', 'ripples'],
  ['autumn', '萧', 'gathering'], ['reeds', '蒹', 'meadow'], ['reeds', '洄', 'upstream'], ['reeds', '阻', 'upstream'],
  ['upstream', '坻', 'island'], ['island', '雎鸠', 'restless'], ['bird', '乔木', 'trees'], ['bird', '幽谷', 'trees'],
  ['bird', '嘤嘤', 'island'], ['bird', '丁丁', 'handle'], ['guest', '苹', 'gathering'], ['guest', '笙', 'ensemble'],
  ['empty', '臧', 'review'], ['advice', '毋', 'guide'], ['dissent', '谄谀', 'flatter'], ['plan', '跲', 'slow'],
  ['corner', '悱', 'guide'], ['sprouts', '揠', 'hurry'], ['small', '蹞', 'horse'], ['carve', '镂', 'polish'],
  ['slow', '讷', 'examine'], ['solemn', '愀然', 'welcome'], ['snow', '霏霏', 'rain'], ['waiting', '俟', 'gift'],
] as const)('on %s the selectable word %s follows its own sense to %s', async (source, label, target) => {
  const frame = await checked(source);
  const exact = visible(frame).find(w => w.text === label);
  expect(exact).toBeDefined();
  const next = linkedReading(frame, { ...exact!, label }, [frame.quote], await flowCorpus());
  expect(next?.quote).toBe(linkedPassages[target][1]);
});

test.each([['同', 'broth'], ['不同', 'limits'], ['和', 'limits']] as const)(
  'the exact selectable word %s keeps its own meaning in the harmony passage', async (label, target) => {
    const frame = await checked('harmony');
    const word = visible(frame).find(w => w.text === label)!;
    const result = linkedReading(frame, { ...word, label }, [frame.quote], await flowCorpus());
    expect(result?.quote).toBe(linkedPassages[target][1]);
  },
);

test.each([
  ['order', '知', 'know'], ['river', '川上', 'ripples'], ['reeds', '道', 'steps'], ['steps', '自卑', 'humble'],
  ['water', '寿', 'moon'], ['still', '未尝', 'nature'], ['nature', '天', 'calling'], ['music', '形', 'waiting'],
  ['balance', '学而不思', 'vantage'], ['enough', '自强', 'sky'], ['age', '天命', 'calling'],
  ['mind', '官', 'present'], ['rest', '身', 'examine'],
] as const)('cross-book reading from %s through %s reaches %s only while its text is live and unread', async (source, label, target) => {
  const rows = await flowCorpus(), frame = await checked(source), destination = await checked(target);
  const selected = visible(frame).find(word => word.text === label);
  expect(selected).toBeDefined();
  const word = { ...selected!, label };
  const result = linkedReading(frame, word, [frame.quote], rows);
  expect(result?.target.id).toBe(destination.sourceId);
  expect(result?.target.source).not.toBe(frame.source);
  expect(result?.quote).toBe(destination.quote);
  expect(linkedReading(frame, word, [frame.quote, destination.quote], rows)).toBeUndefined();
  expect(linkedReading(frame, word, [], rows.filter(r => r.id !== destination.sourceId))).toBeUndefined();
});

test('the graph crosses from stillness to harmony and the broth analogy without a model hold', async () => {
  const budget = { reserveModels: jest.fn(async () => { throw new Error('unexpected hold'); }), chargeModel: jest.fn() };
  const owner = randomUUID();
  async function read(step: Omit<FlowRequest, 'requestId'>) {
    const events: FlowEvent[] = [];
    await withFlowModelBudget(budget, () => runFlow({ ...step, graph: true, requestId: randomUUID() }, owner,
      new AbortController().signal, event => events.push(event)));
    const done = events.at(-1);
    if (done?.type !== 'done') throw new Error('Missing linked passage');
    return done.chain;
  }
  const open = await read({ op: 'open', seed: '' });
  let chain = await read({ op: 'next', chainId: open.chainId, cursor: open.cursor! });
  let frame = chain.frames.find(item => item.quote === linkedPassages.water[1])!;
  for (const [label, target] of [
    ['静', 'still'], ['未尝', 'nature'], ['静', 'measure'], ['和', 'harmony'], ['同', 'broth'], ['味', 'ensemble'],
  ] as const) {
    const { start, end } = visible(frame).find(word => word.text === label)!;
    chain = await read({ op: 'branch', chainId: chain.chainId, fromFrameId: frame.id,
      selection: { textHash: frame.textHash, corpusVersion: frame.corpusVersion, start, end } });
    expect(chain.frames).toHaveLength(1);
    frame = chain.frames[0]!;
    expect(frame).toMatchObject({ ready: true, provenance: 'curated', quote: linkedPassages[target][1] });
    if (target === 'nature') expect(frame.knowledge?.relation).toMatchObject({ type: 'contrast', description: expect.stringContaining('辨知') });
    if (target === 'broth') expect(frame.knowledge?.relation.description).toContain('晏子');
  }
  expect(budget.reserveModels).not.toHaveBeenCalled();
});

test('gloss searches need two separate clues and a live original, never the same two characters twice', async () => {
  const rows = new Map((await flowCorpus()).map(row => [row.id, row]));
  for (const [terms, name] of [
    [['砍树', '同伴'], 'bird'], [['蒿草', '款待'], 'guest'], [['骏马', '十天'], 'horse'], [['迟缓', '敏捷'], 'slow'],
  ] as const) {
    const hit = glossEvidence([...terms], rows, new Set());
    expect(hit?.id).toBe('rysxguji-' + linkedPassages[name][0]);
    expect(glossEvidence([...terms], rows, new Set([hit!.id]))).toBeUndefined();
    expect(glossEvidence([...terms], new Map([[hit!.id, { ...hit!, text: '原文已变' }]]), new Set())).toBeUndefined();
    expect(glossEvidence([terms[0], terms[0]], rows, new Set())).toBeUndefined();
  }
});

test('every added word and fallback has a selectable occurrence, a verified target and its own note', async () => {
  const rows = await flowCorpus();
  const all = [...readingLinks, ...branchLinks];
  expect(new Set(all.map(link => link[3])).size).toBe(all.length);
  expect(new Set(all.map(link => link[4])).size).toBe(all.length);
  for (const [from, labels, to, reflection, description, type, topic, within, senses] of branchLinks) {
    const frame = await checked(from);
    if (within) expect(frame.quote.split(within)).toHaveLength(2);
    for (const key of Object.keys(senses ?? {})) expect(labels.split('|')).toContain(key);
    expect(description.length).toBeGreaterThan(14);
    expect(description.length).toBeLessThanOrEqual(60);
    expect(description).not.toBe(reflection);
    for (const label of labels.split('|')) {
      const occurrences = visible(frame).filter(token => token.text === label);
      const reached = occurrences.some(token => {
        const word = { ...token, label };
        const seen = [frame.quote];
        // A direction may be the second or third choice for this exact word.
        while (seen.length <= all.length) {
          const link = linkedReading(frame, word, seen, rows);
          if (!link) return false;
          expect(seen).not.toContain(link.quote);
          if (link.reflection === reflection) {
            expect(link.quote).toBe(linkedPassages[to][1]);
            expect(link.target.id).toBe('rysxguji-' + linkedPassages[to][0]);
            const sense = senses?.[label];
            expect(link.knowledge).toEqual({ ...(sense ? { sense } : {}), topics: [topic], relation: { type, description } });
            return true;
          }
          seen.push(link.quote);
        }
        throw new Error('Repeated route from ' + from + ' via ' + label);
      });
      expect({ from, label, to, reached }).toEqual({ from, label, to, reached: true });
    }
  }
});

test.each([
  ['water', '乐', ['ripples', 'joys']],
  ['gift', '女', ['meadow', 'grass']],
  ['rest', '而后', ['season', 'plan', 'commitment']],
] as const)('repeated occurrences of %s / %s keep their own readings even when another sense is still unread', async (name, label, targets) => {
  const rows = await flowCorpus(), frame = await checked(name);
  const words = visible(frame).filter(token => token.text === label);
  expect(words).toHaveLength(targets.length);
  for (const [index, token] of words.entries()) {
    const word = { ...token, label };
    const quote = linkedPassages[targets[index]!][1];
    const link = linkedReading(frame, word, [frame.quote], rows);
    expect(link?.quote).toBe(quote);
    expect(linkedReading(frame, word, [frame.quote, quote], rows)).toBeUndefined();
    expect(linkedReading(frame, word, [frame.quote, quote.replace(/[，。；]/gu, '')], rows)).toBeUndefined();
  }
  expect(linkedReading(frame, undefined, [frame.quote], rows)?.labels).not.toContain(label);
});


test.each([
  ['water', '乐', 0, 'ripples', 'yào'],
  ['water', '乐', 1, 'joys', 'lè'],
  ['gift', '女', 0, 'meadow', 'nǚ'],
  ['gift', '女', 1, 'grass', 'rǔ'],
  ['measure', '之中', 0, 'nature', 'zhōng'],
  ['measure', '中', 0, 'harmony', 'zhòng'],
] as const)('explains the selected sense of %s / %s at occurrence %i', async (name, label, index, target, pronunciation) => {
  const frame = await checked(name);
  const word = visible(frame).filter(token => token.text === label)[index]!;
  const link = linkedReading(frame, { ...word, label }, [frame.quote], await flowCorpus());
  expect(link?.quote).toBe(linkedPassages[target][1]);
  expect(link?.knowledge.sense ?? link?.knowledge.relation.description).toContain(pronunciation);
});

test.each([
  ['measure', '发', 0, 'nature'], ['measure', '发', 1, 'tones'],
  ['peach', '投', 0, 'exchange'], ['night', '食', 0, 'taste'], ['broth', '济', 0, 'counsel'],
] as const)('on %s, %s at occurrence %i has a direct, specific route to %s', async (name, label, index, target) => {
  const frame = await checked(name);
  const token = visible(frame).filter(item => item.text === label)[index]!;
  expect(linkedReading(frame, { ...token, label }, [frame.quote], await flowCorpus())?.quote).toBe(linkedPassages[target][1]);
});

test('a word sharing the same route does not inherit a neighbour’s gloss', async () => {
  const rows = await flowCorpus(), frame = await checked('water');
  const water = visible(frame).find(token => token.text === '水')!;
  const link = linkedReading(frame, { ...water, label: '水' }, [frame.quote, linkedPassages.spring[1]], rows);
  expect(link?.quote).toBe(linkedPassages.ripples[1]);
  expect(link?.knowledge.sense).toBeUndefined();
});

test('a selected word cannot borrow another source, sense or nearby word when its routes are exhausted', async () => {
  const rows = await flowCorpus(), frame = await checked('present');
  const token = visible(frame).find(word => word.text === '心不在焉')!;
  const word = { ...token, label: token.text };
  const seen = [frame.quote, linkedPassages.still[1]];
  expect(linkedReading(frame, word, seen, rows)?.quote).toBe(linkedPassages.chess[1]);
  expect(linkedReading(frame, word, [...seen, linkedPassages.chess[1]], rows)?.quote).toBe(linkedPassages.lost[1]);
  expect(linkedReading(frame, word, [...seen, linkedPassages.chess[1], linkedPassages.lost[1]], rows)).toBeUndefined();
  expect(linkedReading({ ...frame, sourceId: 'rysxguji-mengzi-9-10' }, word, seen, rows)).toBeUndefined();
  expect(linkedReading({ ...frame, textHash: 'stale' }, word, seen, rows)).toBeUndefined();
  expect(linkedReading({ ...frame, ready: false }, word, seen, rows)).toBeUndefined();
  expect(linkedReading(frame, { ...word, label: '心' }, seen, rows)).toBeUndefined();
  const cut = { ...frame, quote: frame.quote.slice(0, 4), quoteEnd: frame.quoteStart + 4 };
  expect(linkedReading(cut, word, seen, rows)).toBeUndefined();
});

test('after 80 readings the same word can be followed twice through distinct unread sources without model work', async () => {
  const budget = { reserveModels: jest.fn(async () => { throw new Error('unexpected hold'); }), chargeModel: jest.fn() };
  const owner = randomUUID();
  async function read(step: Omit<FlowRequest, 'requestId'>) {
    const events: FlowEvent[] = [];
    await withFlowModelBudget(budget, () => runFlow({ ...step, graph: true, requestId: randomUUID() }, owner,
      new AbortController().signal, event => events.push(event)));
    const done = events.at(-1);
    if (done?.type !== 'done') throw new Error('Missing linked passage');
    return done.chain;
  }
  let chain = await read({ op: 'open', seed: '' });
  for (let turn = 0; turn < 5; turn++) chain = await read({ op: 'next', chainId: chain.chainId, cursor: chain.cursor! });
  let frame = chain.frames.at(-1)!;
  expect(frame).toMatchObject({ ordinal: 80, quote: linkedPassages.night[1] });
  for (const [label, target, clue] of [
    ['思', 'vantage', '须臾'],
    ['思', 'chess', '专心'],
    ['学', 'lost', '放心'],
  ] as const) {
    const { start, end } = visible(frame).find(word => word.text === label)!;
    chain = await read({ op: 'branch', chainId: chain.chainId, fromFrameId: frame.id,
      selection: { textHash: frame.textHash, corpusVersion: frame.corpusVersion, start, end } });
    expect(chain.frames).toHaveLength(1);
    expect(chain.entry?.label).toBe(label);
    frame = chain.frames[0]!;
    expect(frame).toMatchObject({ ready: true, provenance: 'curated', quote: linkedPassages[target][1] });
    expect(frame.knowledge?.relation.description).toContain(clue);
  }
  expect(budget.reserveModels).not.toHaveBeenCalled();
  expect(budget.chargeModel).not.toHaveBeenCalled();
});
