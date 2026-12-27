/** @jest-environment node */
import { flowCorpus } from '@/lib/flow/candidates';
import { classicalBreaks } from '@/lib/flow/lexemes';
import { linkedPassages, linkedReading } from '@/lib/flow/reading-links';
import type { FlowFrame } from '@/lib/flow/contracts';

const { ranges } = require('../../shared/flow/classic-text') as {
  ranges(frame: FlowFrame): { text: string; start: number; end: number }[];
};

// Fixed source order and denominator. Run the same test on both revisions
// with FLOW_LINK_COVERAGE=1 to report actual selectable positions, including
// repeated words and particles, independently of how many links are authored.
const walk = [
  'opening', 'order', 'end', 'spring', 'river', 'autumn', 'reeds', 'water', 'still', 'empty',
  'balance', 'enough', 'ask', 'bell', 'music', 'bird', 'guest', 'friends', 'alone', 'candid',
  'advice', 'dissent', 'teacher', 'eager', 'corner', 'guide', 'sprouts', 'hurry', 'basket', 'small',
  'horse', 'carve', 'polish', 'infer', 'inquire', 'know', 'doubt', 'listen', 'slow', 'examine',
  'compare', 'solemn', 'welcome', 'change', 'eclipse', 'renew', 'daily', 'review', 'young', 'pine',
  'moon', 'snow', 'rain', 'dawn', 'strings', 'waiting', 'gift', 'quince', 'peach', 'returnKind',
  'blame', 'empathy', 'assist', 'steps', 'ripples', 'present', 'shao', 'dance', 'forget', 'age',
  'measure', 'harmony', 'limits', 'rest', 'plan', 'act', 'promise', 'discern', 'mind', 'night',
] as const;

test('the opening order is stable and deliberate taps still reach unread quotations', async () => {
  const rows = await flowCorpus();
  const byId = new Map(rows.map(row => [row.id, row]));
  const seen: string[] = [];
  const counts = { sources: walk.length, positions: 0, isolated: 0, isolatedCrossBook: 0,
    alternativeAfterFirst: 0, withHistory: 0, withHistoryCrossBook: 0, sourcesWithChoice: 0 };

  for (const [index, name] of walk.entries()) {
    const [id, quote, meaning] = linkedPassages[name];
    const row = byId.get('rysxguji-' + id)!;
    const quoteStart = row.text.indexOf(quote);
    const frame: FlowFrame = {
      id: name, ordinal: index + 1, ready: true, quote, quoteStart, quoteEnd: quoteStart + quote.length,
      fullText: row.text, lexicalBreaks: classicalBreaks(row.text, (row as { lexicalBreaks?: number[] }).lexicalBreaks),
      source: row.source, sourceId: row.id, textHash: row.textHash, corpusVersion: row.corpusVersion,
      chapterLabel: row.chapter, meaning, reflection: '', reflectionSpans: [], anchors: [], provenance: 'curated',
    };
    seen.push(quote);
    const next = walk[index + 1];
    expect(linkedReading(frame, undefined, seen, rows)?.quote).toBe(next && linkedPassages[next][1]);

    const destinations = new Set<string>();
    for (const token of ranges(frame)) {
      if (token.start < frame.quoteStart || token.end > frame.quoteEnd) continue;
      counts.positions++;
      const word = { ...token, label: token.text };
      const first = linkedReading(frame, word, [quote], rows);
      if (!first) continue;
      counts.isolated++;
      if (first.target.source !== row.source) counts.isolatedCrossBook++;
      const alternative = linkedReading(frame, word, [quote, first.quote], rows);
      if (alternative) {
        expect([quote, first.quote]).not.toContain(alternative.quote);
        counts.alternativeAfterFirst++;
      }
      const later = linkedReading(frame, word, seen, rows);
      if (later) {
        expect(seen).not.toContain(later.quote);
        counts.withHistory++;
        if (later.target.source !== row.source) counts.withHistoryCrossBook++;
        destinations.add(later.quote);
      }
    }
    if (destinations.size > 1) counts.sourcesWithChoice++;
  }

  if (process.env.FLOW_LINK_COVERAGE === '1') console.info(JSON.stringify(counts));
  // Reported against this exact segmentation. If it changes, compare the
  // reachable destinations before accepting a new denominator.
  expect(counts.positions).toBe(1132);
  expect(counts.alternativeAfterFirst).toBeGreaterThanOrEqual(367);
  expect(counts.withHistory).toBeGreaterThanOrEqual(730);
  expect(counts.withHistoryCrossBook).toBeGreaterThanOrEqual(393);
  expect(counts.sourcesWithChoice).toBeGreaterThanOrEqual(71);
});
