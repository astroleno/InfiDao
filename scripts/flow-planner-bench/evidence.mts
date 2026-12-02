import { isDeepStrictEqual } from 'node:util';
import type { ContentScope } from '@/lib/content/contracts';
import type { FlowFrame } from '@/lib/flow/contracts';
import type { CandidateRange } from '@/lib/flow/context';
import type { PassageRecord } from '@/types';
import { sha } from './pair-format.mjs';

export type InputCandidate = { sourceId: string; text: string; excerptStart?: number };
type Identity = { sourceId: string; corpusVersion: string; textHash: string };
type Observation = Readonly<{
  scope: { readonly [Key in keyof ContentScope]: Readonly<ContentScope[Key]> };
  recalled: readonly Readonly<CandidateRange>[];
  compact: readonly Readonly<CandidateRange>[];
}>;
type ReadPassage = (id: string, version: string) => Promise<PassageRecord | undefined>;

export class EvidenceError extends Error {
  code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const fits = (text: string, at: number) => !(at > 0 && at < text.length &&
  /[\uD800-\uDBFF]/u.test(text[at - 1]!) && /[\uDC00-\uDFFF]/u.test(text[at]!));
export function exactRange(text: string, start: number, end: number) {
  return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= text.length &&
    fits(text, start) && fits(text, end);
}

export function scopedPassages(scope: ContentScope, findCore: ReadPassage, findActivePoetry: ReadPassage) {
  const cache = new Map<string, Promise<PassageRecord | undefined>>();
  return ({ sourceId, corpusVersion, textHash }: Identity) => {
    const declaredPack = sourceId.startsWith('poetry-') ? 'poetry' : 'core';
    const activeVersion = scope.versions[declaredPack];
    if (!activeVersion || !scope.packIds.includes(declaredPack) ||
        (declaredPack === 'core' && corpusVersion !== activeVersion)) return Promise.resolve(undefined);
    const key = JSON.stringify([sourceId, corpusVersion, textHash]);
    const found = cache.get(key);
    if (found) return found;
    const read = declaredPack === 'poetry' ? findActivePoetry : findCore;
    const lookup = read(sourceId, activeVersion).then(row => {
      if (row && row.id === sourceId && row.corpusVersion === corpusVersion && row.textHash === textHash &&
          sha(row.text) === textHash && (declaredPack !== 'poetry' || row.work?.packId === 'poetry')) return row;
      return undefined;
    });
    cache.set(key, lookup);
    return lookup;
  };
}

type ScopedRead = ReturnType<typeof scopedPassages>;

export async function checkWindows(scope: ContentScope, observation: Observation, generations: readonly InputCandidate[][], read: ScopedRead) {
  if (!isDeepStrictEqual(observation.scope, scope)) throw new EvidenceError('RETRIEVAL_SCOPE_MISMATCH');
  if (observation.recalled.length > 40 || observation.compact.length > 12) throw new EvidenceError('PRODUCTION_LIMIT_MISMATCH');
  for (const range of [...observation.recalled, ...observation.compact]) {
    const row = await read(range);
    if (!row) throw new EvidenceError('RETRIEVAL_SOURCE_IDENTITY_MISMATCH');
    if (!exactRange(row.text, range.start, range.end) ||
        (range.selectedStart !== undefined && !exactRange(row.text, range.selectedStart, range.end)) ||
        (range.selectedStart !== undefined && range.selectedStart < range.start)) {
      throw new EvidenceError('RETRIEVAL_UTF16_MISMATCH');
    }
  }
  const rows = await Promise.all(observation.compact.map(async range => {
    const row = await read(range);
    if (!row) throw new EvidenceError('RETRIEVAL_SOURCE_IDENTITY_MISMATCH');
    return { sourceId: row.id, start: range.start, text: row.text.slice(range.start, range.end),
      explicitStart: row.work?.packId === 'poetry' };
  }));
  return { checkedRanges: observation.recalled.length + observation.compact.length, generationInputs: generations.map(items => ({
    count: items.length, sha256: sha(JSON.stringify(items)),
    matchesCompact: items.length === rows.length && rows.every((window, index) => {
      const actual = items[index];
      return actual?.sourceId === window.sourceId && actual.text === window.text &&
        (!window.explicitStart && actual.excerptStart === undefined || actual.excerptStart === window.start);
    }),
  })) };
}

export function windowsAtEmission(observation: Observation | undefined, audit: Awaited<ReturnType<typeof checkWindows>> | null,
  generationCount: number) {
  if (!observation || !audit || generationCount < 1 || generationCount > audit.generationInputs.length ||
      audit.generationInputs.some(entry => !entry.matchesCompact)) return [];
  return observation.compact;
}

export async function checkedFrame(frame: FlowFrame, windows: readonly Readonly<CandidateRange>[], read: ScopedRead) {
  const row = await read(frame);
  const verified = !!(row && windows.some(window => window.sourceId === frame.sourceId &&
    window.corpusVersion === frame.corpusVersion && window.textHash === frame.textHash &&
    frame.quoteStart >= window.start && frame.quoteEnd <= window.end) &&
    frame.fullText === row.text && exactRange(row.text, frame.quoteStart, frame.quoteEnd) &&
    row.text.slice(frame.quoteStart, frame.quoteEnd) === frame.quote);
  return { ready: frame.ready, verified, sourceId: frame.sourceId, corpusVersion: frame.corpusVersion,
    textHash: frame.textHash, start: frame.quoteStart, end: frame.quoteEnd, ...(verified &&
      { quote: frame.quote, meaning: frame.meaning, reflection: frame.reflection }) };
}
