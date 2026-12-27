/** @jest-environment node */
import { connectedRecords, previousReading, streamEntries } from '@/lib/flow-browser/continuity';
import type { FlowPathRecord } from '@/lib/flow-browser/storage';

const record = (pathId: string, frames: string[], parentPathId: string | null = null, fromFrameId?: string) => ({
  pathId, parentPathId, chain: { chainId: pathId + '-chain', kind: 'remote', frames: frames.map(id => ({ id })) },
  ...(fromFrameId ? { parentEntry: { fromFrameId, anchorId: 'word', label: '知' } } : {}),
}) as FlowPathRecord;

test('projects the connected prefix while preserving original chain ownership', async () => {
  const root = record('root', ['a', 'b', 'c']);
  const child = record('child', ['d', 'e'], 'root', 'b');
  const leaf = record('leaf', ['f', 'g'], 'child', 'd');
  const store = new Map([root, child, leaf].map(item => [item.pathId, item]));
  const records = await connectedRecords(leaf, async id => store.get(id) || null);
  const entries = streamEntries(records);
  expect(entries.map(item => item.frame.id)).toEqual(['a', 'b', 'd', 'f', 'g']);
  expect(entries.map(item => item.chainId)).toEqual(['root-chain', 'root-chain', 'child-chain', 'leaf-chain', 'leaf-chain']);
  expect(root.chain.frames.map((item: { id: string }) => item.id)).toEqual(['a', 'b', 'c']);
});

test('cloned appends keep earlier words while changed explanations and new owners get fresh bindings', () => {
  const first = record('root', ['a', 'b']);
  const previous = streamEntries([first]);
  const next = record('root', ['a', 'b', 'c']);
  next.chain.frames[1].reflection = '补全';
  const updated = streamEntries([next], previous);
  expect(updated[0]).toBe(previous[0]);
  expect(updated[1]).not.toBe(previous[1]);
  expect(updated[1]?.frame.reflection).toBe('补全');
  expect(updated[2]?.frame.id).toBe('c');
  expect(streamEntries([record('other', ['a'])], updated)[0]).not.toBe(previous[0]);
});

test('missing history and cycles never hide the current readable passage or loop', async () => {
  const root = record('root', ['a'], 'leaf', 'b');
  const leaf = record('leaf', ['b'], 'root', 'a');
  const load = jest.fn(async (id: string) => id === 'root' ? root : leaf);
  expect((await connectedRecords(leaf, load)).map(item => item.pathId)).toEqual(['root', 'leaf']);
  expect(load).toHaveBeenCalledTimes(1);
  expect(streamEntries(await connectedRecords(leaf, async () => null)).map(item => item.frame.id)).toEqual(['b']);
});

test('a previous quote and a selected word require the correct stored parent and original range', () => {
  const root = record('root', ['a', 'b']);
  const branch = record('child', ['c'], 'root', 'b');
  const selection = { start: 0, end: 1, textHash: 'hash', corpusVersion: 'v1' };
  const parent = { id: 'b', quote: '知止。', fullText: '知止。', ready: true, lexicalBreaks: [0, 1, 2, 3], ...selection };
  root.chain.frames[1] = parent;
  branch.chain.frames[0].ready = true;
  const origin = { fromFrameId: 'b', label: '知', anchorId: 'text:0:1', selection };
  branch.parentEntry = origin;
  const records = [root, branch], entries = streamEntries(records);
  const previous = () => previousReading(entries, entries[2]!, records);
  expect(previous()).toEqual({ prior: entries[1], word: '知' });
  Object.assign(parent, { quote: '知', quoteStart: 0, quoteEnd: 1 });
  expect(previous()?.selected).toEqual({ start: 0, end: 1 });
  Object.assign(parent, { quote: '止。', quoteStart: 1, quoteEnd: 3 });
  expect(previous()?.selected).toBeUndefined();
  expect(previousReading(entries, entries[2]!)).toBeUndefined();
  branch.parentEntry = { ...origin, label: '别' };
  expect(previous()?.word).toBeUndefined();
  branch.parentEntry = { ...origin, selection: { ...selection, textHash: 'older' } };
  expect(previous()?.word).toBeUndefined();
  branch.parentEntry = { ...origin, thought: '另一件事' };
  expect(previous()).toBeUndefined();
  branch.parentEntry = { ...origin, fromFrameId: 'a' };
  expect(previous()).toBeUndefined();
  branch.parentEntry = origin;
  branch.parentPathId = 'sibling';
  expect(previous()).toBeUndefined();
});
