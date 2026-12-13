/** @jest-environment node */
import { resolveContentScope } from '@/lib/content/scope';
import { resetContentStore } from '@/lib/content/store';
import { continuationEvidence, findFlowPassage, parallelReading } from '@/lib/flow/candidates';
import type { FlowFrame } from '@/lib/flow/contracts';
import { poemEvidenceFor } from '@/lib/flow/poem-evidence';
import { readingReferences } from '@/lib/flow/word-evidence';

const withPoetry = process.getBuiltinModule?.('node:sqlite') ? describe : describe.skip;
afterAll(resetContentStore);

async function reading(sourceId: string, quote: string): Promise<FlowFrame> {
  const row = (await findFlowPassage(sourceId))!;
  const quoteStart = row.text.indexOf(quote);
  expect(quoteStart).toBeGreaterThanOrEqual(0);
  return {
    id: 'last', ordinal: 2, sourceId, quote, source: row.source, fullText: row.text, chapterLabel: row.chapter,
    quoteStart, quoteEnd: quoteStart + quote.length, ...(row.work ? { work: row.work } : {}), corpusVersion: row.corpusVersion,
    textHash: row.textHash, anchors: [], meaning: '', reflection: '', reflectionSpans: [], provenance: 'model', ready: true,
  };
}

test('a completed reading can suggest another sense-grounded original, but not a stale or repeated one', async () => {
  const last = await reading('rysxguji-lunyu-15-21', '其恕乎！己所不欲，勿施于人。');
  const scope = await resolveContentScope();
  const { reference } = await continuationEvidence(last, scope, new Set(), [last.quote]);
  expect(reference?.sourceId).toBe('rysxguji-lunyu-6-26');
  expect(reference!.passage.text).toContain(reference!.phrase);
  expect(await continuationEvidence(last, scope, new Set([reference!.sourceId]), [])).toEqual({});
  expect(await continuationEvidence(last, scope, new Set(), [reference!.phrase])).toEqual({});
  expect(await continuationEvidence({ ...last, ready: false }, scope, new Set(), [])).toEqual({});
  expect(await continuationEvidence({ ...last, corpusVersion: 'old' }, scope, new Set(), [])).toEqual({});
});

test('a shared word across sentences or a single broad topic cannot redirect the next passage', async () => {
  expect([...readingReferences('闻之。乐在其中。')]).toEqual([]);
  const last = await reading('rysxguji-lunyu-13-23', '君子和而不同，小人同而不和');
  last.knowledge = { topics: ['君子', '君子', '天下'], relation: { type: 'related', description: '君子之道' } };
  const scope = await resolveContentScope();
  const excluded = new Set([...readingReferences(last.quote)].map(ref => ref.sourceId));
  expect(await continuationEvidence(last, scope, excluded, [])).toEqual({});
});

withPoetry('cross-poem details within a verified edition', () => {
  const quote = '臨邛美人連山眉，低抱琵琶含怨思。';
  const poem = { word: '琵琶', quote, offset: quote.indexOf('琵琶'), workId: '026a4fa248cb25990298527b4ab4ac09' };
  test('a nearby grievance distinguishes this pipa from an isolated instrument name', async () => {
    const version = (await resolveContentScope(['poetry'])).versions.poetry!;
    const { reference } = await poemEvidenceFor(poem, '', [], version, new Set(), [quote]);
    expect(reference?.phrase).toBe('千載琵琶作胡語，分明怨恨曲中論。');
    expect(reference!.passage.work!.workId).not.toBe(poem.workId);
    expect(reference!.passage.text).toContain(reference!.phrase);
    expect((await poemEvidenceFor(poem, '', [], version, new Set([reference!.sourceId]), [])).reference?.sourceId)
      .not.toBe(reference!.sourceId);
    expect((await poemEvidenceFor(poem, '', [], version, new Set(), [reference!.phrase])).reference?.phrase)
      .not.toBe(reference!.phrase);
    for (const input of [{ ...poem, offset: 0 }, { ...poem, quote: '琵琶。怨思', offset: 0 }]) {
      expect(await poemEvidenceFor(input, '', [], version, new Set(), [])).toEqual({ poem: input });
    }
    expect(await poemEvidenceFor(poem, '', [], 'withdrawn', new Set(), [])).toEqual({ poem });
  });

  test('a garment and a traveller can lead to the original verse, then to the next unread line', async () => {
    const scope = await resolveContentScope(['poetry']);
    const original = '出門當旅食，中路授寒衣。';
    const selection = { word: '寒衣', quote: original, offset: original.indexOf('寒衣'), workId: '0fb5ff1ab0d227e4ab8a83ebf6a84af5' };
    const { reference } = await poemEvidenceFor(selection, '', ['游子', '临行'], scope.versions.poetry!, new Set(), [original]);
    expect(reference?.phrase).toBe('慈母手中線，遊子身上衣。');
    const last = await reading(reference!.sourceId, reference!.phrase);
    const next = await continuationEvidence(last, scope, new Set(), [original, last.quote]);
    expect(next.reference?.phrase).toBe('臨行密密縫，意恐遲遲歸。');
    expect(await continuationEvidence(last, await resolveContentScope(), new Set(), [])).toEqual({});
  });
});


test.each([
  ['shijing-1-2', '参差荇菜，左右流之。', '荇菜', '左右采之'],
  ['shijing-1-2', '参差荇菜，左右流之。', '荇', '左右采之'],
  ['shijing-187-1', '皎皎白驹，食我场苗。', '白驹', '食我场藿'],
  ['shijing-114-1', '蟋蟀在堂，岁聿其莫。', '蟋蟀', '岁聿其逝'],
])('rare expression %s / %s / %s brings an unread variation from the actual corpus', async (source, quote, label, variation) => {
  const frame = await reading('rysxguji-' + source, quote);
  const scope = await resolveContentScope();
  const start = frame.fullText.indexOf(label), word = { label, start, end: start + label.length };
  const first = await parallelReading(frame, word, scope, new Set(), [quote]);
  expect(first.reference?.phrase).toContain(variation);
  expect(first.reference?.passage.text).toContain(first.reference!.phrase);
  expect(first.reference?.sourceId).not.toBe(frame.sourceId);
  expect((await parallelReading(frame, word, scope, new Set(), [quote, first.reference!.phrase])).reference?.phrase)
    .not.toEqual(first.reference?.phrase);
  expect((await parallelReading(frame, word, scope, new Set([first.reference!.sourceId]), [quote])).reference?.sourceId)
    .not.toEqual(first.reference?.sourceId);
  for (const invalid of [{ ...frame, textHash: 'changed' }, { ...frame, ready: false }, { ...frame, corpusVersion: 'stale' }]) {
    expect(await parallelReading(invalid, word, scope, new Set(), [])).toEqual({});
  }
  expect(await parallelReading(frame, { ...word, start: start + 1 }, scope, new Set(), [])).toEqual({});
});

test('a shared rare noun alone never carries detail from the next sentence', async () => {
  const frame = await reading('rysxguji-shijing-1-2', '荇菜');
  expect(await parallelReading(frame, { label: '荇菜', start: frame.quoteStart, end: frame.quoteEnd },
    await resolveContentScope(), new Set(), [])).toEqual({});
});
