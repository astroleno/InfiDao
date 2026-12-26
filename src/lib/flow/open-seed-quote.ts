import type { ContentScope } from '@/lib/content/contracts';
import { poetryBodyMatches } from '@/lib/content/store';
import type { PassageRecord } from '@/types';
import { flowCorpus, flowRawCorpus } from './candidates';
import { repeatsQuotation, type CandidateRange } from './context';

const variants = require('../../../shared/content/traditional-simplified.json') as Record<string, string>;
const { normalize } = require('../../../shared/content/text.cjs') as { normalize: (text: string) => string };
const han = /\p{Script=Han}/u;
const layout = /[\p{P}\p{Z}\s]/u;
const separators = new RegExp(layout.source, 'gu');
const quotation = /「([^「」『』“”‘’"']+)」|『([^「」『』“”‘’"']+)』|“([^「」『』“”‘’"']+)”|‘([^「」『』“”‘’"']+)’|"([^「」『』“”‘’"']+)"|'([^「」『』“”‘’"']+)'/gu;
const quoteMark = /[「」『』“”‘’"']/u;
const lineBreak = /[\r\n\u2028\u2029]/u;
const paragraphBreak = /(?:\r\n|[\n\u2028]|\r(?!\n))[\p{Zs}\t]*(?:\r\n|[\r\n\u2028])|\u2029/u;
const clauseBoundary = /[\p{P}\r\n\u2028\u2029]/u;

export function explicitOpenQuotation(seed: string) {
  if (seed.length > 120) return;
  const matches = [...seed.matchAll(quotation)], match = matches[0];
  if (!match || matches.length !== 1 || quoteMark.test(seed.slice(0, match.index) + seed.slice(match.index + match[0].length))) return;
  return quotationCue(match.slice(1).find(part => part !== undefined)!.trim());
}

function quotationCue(text: string) {
  if (text.length > 80 || lineBreak.test(text)) return;
  const letters = [...text.replace(separators, '')];
  if (letters.length < 5 || letters.length > 60 || !letters.every(char => han.test(char))) return;
  return { text, key: normalize(letters.join('')) };
}

let spellings: Map<string, string[]> | undefined;
function equivalentHan() {
  if (spellings) return spellings;
  const index = new Map<string, string[]>();
  const glyph = /^\p{Script=Han}$/u;
  for (const original in variants) {
    const normalized = variants[original]!;
    if (original === normalized || !glyph.test(original) || !glyph.test(normalized)) continue;
    const group = index.get(normalized);
    if (group) group.push(original);
    else index.set(normalized, [normalized, original]);
  }
  return spellings = index;
}

export type OpenSeedQuote = { passage: PassageRecord; range: CandidateRange & { match: 'exact' | 'punctuation' | 'script' | 'punctuation-and-script' } };
export type OpenSeedQuoteResolution = { hit: OpenSeedQuote } | { reason: 'missing' | 'ambiguous' | 'unbounded' | 'unavailable' };

export async function resolveOpenSeedQuote(seed: string, scope: ContentScope): Promise<OpenSeedQuoteResolution | undefined> {
  const cue = explicitOpenQuotation(seed);
  return cue ? resolveCue(cue, scope) : undefined;
}

type ReaderQuotation = {
  direct?: OpenSeedQuote & { quote: string };
  resolution?: OpenSeedQuoteResolution;
  comparison?: { passage: PassageRecord; phrase: string; start: number; whole: boolean };
};

// A remembered couplet can differ by a character from this edition. One
// half must survive intact. FTS only narrows the search; inspect bounded
// clauses in the original, and never treat a near match as a verified head.
async function nearbyCouplet(key: string, version: string | undefined, whole: boolean): Promise<ReaderQuotation['comparison']> {
  const wanted = Array.from(key);
  if (wanted.length < 9 || wanted.length > 32) return;
  const half = Math.floor(wanted.length / 2);
  const parts = [wanted.slice(0, half).join(''), wanted.slice(half).join('')];
  const rows = await poetryBodyMatches(parts, version).catch(() => undefined);
  let result: ReaderQuotation['comparison'];
  for (const passage of rows ?? []) {
    if (!passage.work || /[\p{Co}\uFFFD]/u.test(passage.text)) continue;
    const letters = [...passage.text.matchAll(/\p{Script=Han}/gu)];
    for (let i = 0; i + wanted.length <= letters.length; i++) {
      const start = letters[i]!.index, last = letters[i + wanted.length - 1]!;
      const end = last.index + last[0].length;
      if (end - start > 80 || (start && !clauseBoundary.test(passage.text[start - 1]!)) ||
          (end < passage.text.length && !clauseBoundary.test(passage.text[end]!))) continue;
      const phrase = passage.text.slice(start, end);
      if (paragraphBreak.test(phrase)) continue;
      const chars = Array.from(normalize(phrase.replace(separators, '')));
      if (chars.length !== wanted.length || !chars.every(char => han.test(char))) continue;
      const differences = chars.filter((char, j) => char !== wanted[j]).length;
      if (differences > 1) continue;
      if (!differences || result) return;
      result = { passage, phrase, start, whole };
    }
  }
  return result;
}

function readingLine({ passage, range }: OpenSeedQuote) {
  // The displayed line can include its short second clause. Keep the
  // matched range independent for diagnostics and surrounding-text lookup.
  const line = passage.text.slice(range.start, range.end);
  const tail = /[，,；;]$/u.test(line) &&
    /^[\p{Script=Han}、]{1,24}[。！？!?]/u.exec(passage.text.slice(range.end))?.[0];
  if (tail && line.length + tail.length <= 80) return line + tail;
  // A matched clause inside reported speech may end in the closing marks
  // of a quotation that started before this clause. Keep balanced pairs.
  return line.replace(/[“”‘’「」『』《》〈〉（）"']+$/u, (end) => {
    const pairs = ['“”', '‘’', '「」', '『』', '《》', '〈〉', '（）', '""', "''"];
    const body = line.slice(0, -end.length);
    let kept = '';
    for (const mark of end) {
      const pair = pairs.find(item => item[1] === mark);
      if (!pair || !(body + kept).includes(pair[0]!)) break;
      kept += mark;
    }
    return kept;
  });
}

// Only a whole, independently located quotation can be read immediately.
// Even one extra question outside the quotation keeps the ordinary planner.
export async function readerQuotation(seed: string, scope: ContentScope): Promise<ReaderQuotation> {
  if (seed.length > 120 || scope.unavailable.length) return {};
  const text = seed.trim();
  const quoted = explicitOpenQuotation(text);
  const whole = !quoted || text.match(quotation)?.[0] === text;
  const cue = quoted ?? (/^[\p{Script=Han}，。！？；：、,.!?;:\p{Z}\t]+$/u.test(text) ? quotationCue(text) : undefined);
  if (!cue) return {};
  const result = await resolveCue(cue, scope);
  if ('hit' in result) return whole ? { direct: { ...result.hit, quote: readingLine(result.hit) } } : { resolution: result };
  if (result.reason === 'missing' && scope.packIds.includes('poetry')) {
    const comparison = await nearbyCouplet(cue.key, scope.versions.poetry, whole);
    if (comparison) return { comparison };
  }
  return quoted ? { resolution: result } : {};
}

async function resolveCue(cue: { text: string; key: string }, scope: ContentScope): Promise<OpenSeedQuoteResolution> {
  const forms = equivalentHan();
  // Filter on a required glyph before looking for whole phrases. Indexing
  // whitespace-stripped text would lose the original UTF-16 positions.
  const groups = Array.from(cue.key, char => forms.get(char) ?? [char]);
  const pivot = groups.find(group => group.length === 1)?.[0];
  const pattern = groups.map(group => '[' + group.join('') + ']').join(layout.source + '*');
  const phrase = new RegExp(pattern, 'gu');
  const core = scope.packIds.includes('core') ? await flowRawCorpus() : [];
  const suppliedLetters = cue.text.replace(separators, '');
  const suppliedNormalized = normalize(cue.text);
  let result: OpenSeedQuoteResolution | undefined;
  const verify = (passages: readonly PassageRecord[]) => {
    for (const passage of passages) {
      if (pivot && !passage.text.includes(pivot)) continue;
      phrase.lastIndex = 0;
      for (let match = phrase.exec(passage.text); match; match = phrase.exec(passage.text)) {
        const start = match.index, last = phrase.lastIndex;
        // Resume after one whole glyph to count overlapping occurrences.
        phrase.lastIndex = start + (passage.text.codePointAt(start)! > 0xffff ? 2 : 1);
        if (result) return true;
        const text = passage.text.slice(start, last);
        const before = passage.text.slice(0, start).replace(/[\p{Z}\t]+$/u, '');
        const after = passage.text.slice(last).replace(/^[\p{Z}\t]+/u, '');
        const punctuation = /^[\p{P}]+/u.exec(passage.text.slice(last))?.[0] ?? '';
        const end = last + punctuation.length;
        const original = passage.text.slice(start, end);
        if (end - start > 80 || paragraphBreak.test(text) ||
            (before && !clauseBoundary.test(before.at(-1)!)) || (after && !clauseBoundary.test(after[0]!)) ||
            normalize(original.replace(separators, '')) !== cue.key) {
          result = { reason: 'unbounded' };
          continue;
        }
        const script = original.replace(separators, '') !== suppliedLetters;
        const marks = normalize(original) !== suppliedNormalized;
        result = { hit: { passage, range: { sourceId: passage.id, corpusVersion: passage.corpusVersion, textHash: passage.textHash, start, end,
          match: marks ? (script ? 'punctuation-and-script' : 'punctuation') : (script ? 'script' : 'exact') } } };
      }
    }
    return false;
  };
  if (verify(core)) return { reason: 'ambiguous' };
  if (scope.packIds.includes('poetry')) {
    const poetry = await poetryBodyMatches(cue.key, scope.versions.poetry).catch(() => undefined);
    if (!poetry) return { reason: 'unavailable' };
    if (verify(poetry)) return { reason: 'ambiguous' };
  }
  if (result && 'hit' in result) {
    const { passage } = result.hit;
    if (/[\p{Co}\uFFFD]/u.test(passage.text) || (!passage.work && !(await flowCorpus()).includes(passage))) {
      return { reason: 'unavailable' };
    }
  }
  return result ?? { reason: 'missing' };
}

export function applyOpenSeedQuote(recalled: PassageRecord[], resolution: OpenSeedQuoteResolution | undefined,
  excluded: ReadonlySet<string>, previousQuotes: string[]) {
  if (!resolution || !('hit' in resolution)) return { recalled, quoteRange: undefined, seedQuote: resolution };
  const { passage, range } = resolution.hit;
  if (excluded.has(passage.id) || repeatsQuotation(passage.text.slice(range.start, range.end), previousQuotes)) {
    return { recalled, quoteRange: undefined, seedQuote: { reason: 'excluded' as const } };
  }
  const added = !recalled.some(row => row.id === passage.id);
  return {
    recalled: added ? [...recalled.slice(0, 39), passage] : recalled,
    quoteRange: { ...range, added }, seedQuote: range,
  };
}
