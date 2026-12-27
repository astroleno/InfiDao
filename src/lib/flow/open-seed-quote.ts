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

type ReaderLine = OpenSeedQuote & { quote: string; quoteStart: number };
type ReaderQuotation = {
  direct?: ReaderLine;
  adjacent?: ReaderLine;
  resolution?: OpenSeedQuoteResolution;
  comparison?: { passage: PassageRecord; phrase: string; start: number; whole: boolean; pair?: [string, string] };
};

// Only two self-contained lines in the same metre can supply a plan of
// their own. Keep an ordinary planner for prose, questions and fragments.
function versePair(text: string): [string, string] | undefined {
  const match = /^(\p{Script=Han}{5}|\p{Script=Han}{7})[，,](\p{Script=Han}{5}|\p{Script=Han}{7})[。.!！?？]?$/u.exec(text);
  if (!match || Array.from(match[1]!).length !== Array.from(match[2]!).length) return;
  return [match[1]!, match[2]!];
}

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

// Recognize requests for literal neighbours only. A comparison, a
// question about meaning or additional context still needs a planner.
function adjacentLineRequest(text: string) {
  if (lineBreak.test(text)) return;
  const compact = text.replace(/[\p{Zs}\t]/gu, '').replace(/^[请請][问問][，,]?/u, '');
  const request = /[，,。；;：:]?的?(下一句|下句|[后後]一句|下半句|上一句|上句|前一句|上半句)(?:是什[么麼]|是哪一句|怎[么麼][写寫说說接]|是|呢)?[。？！?!.]*$/u.exec(compact);
  if (!request || !request.index) return;
  // The entire remaining prefix must itself resolve to one original.
  const fragment = compact.slice(0, request.index);
  const cue = fragment.match(quotation)?.[0] === fragment ? explicitOpenQuotation(fragment)
    : /^[\p{Script=Han}，。！？；：、,.!?;:]+$/u.test(fragment) ? quotationCue(fragment) : undefined;
  return cue && { cue, half: request[1]!.endsWith('半句'), previous: /^[上前]/u.test(request[1]!) };
}

function previousLine(hit: OpenSeedQuote, half: boolean): ReaderLine | undefined {
  // Work back from the unique, bounded occurrence in this same edition.
  // Never step past a speaker change, newline or an intervening quotation.
  const before = hit.passage.text.slice(0, hit.range.start).replace(/[\p{Zs}\t]+$/u, '');
  // Stay within one sentence. Only a comma can join two half-lines.
  // Parallel prose may have one internal comma before its semicolon,
  // e.g. 学而不思，则罔； followed by 思而不学，则殆。
  const semicolon = /[；;]$/u.test(before);
  if (semicolon && (half || hit.passage.work)) return;
  const previous = semicolon
    ? /(?:^|[。！？；;?!“「『\r\n\u2028\u2029])([\p{Script=Han}、]{2,20}(?:[，,][\p{Script=Han}、]{1,16})?[；;])$/u
    : /(?:^|[。！？；;?!“「『\r\n\u2028\u2029])([\p{Script=Han}、]{2,20}[，,])$/u;
  const quote = previous.exec(before)?.[1];
  if (!quote || /[曰云問问答]/u.test(quote + hit.passage.text.slice(hit.range.start, hit.range.end))) return;
  return { ...hit, quote, quoteStart: before.length - quote.length };
}

function nextLine(hit: OpenSeedQuote, half: boolean): ReaderLine | undefined {
  const { passage, range } = hit;
  const end = passage.text[range.end - 1]!;
  if (!(half ? /[，,]/u : /[，；,;。！？?!]/u).test(end)) return;
  // Stay in this passage and sentence structure. Do not follow a closing
  // quotation into another speaker, join paragraphs or infer missing words.
  const tail = passage.text.slice(range.end);
  const spaces = /^[\p{Zs}\t]*/u.exec(tail)![0].length;
  const following = tail.slice(spaces);
  const line = /^[\p{Script=Han}、]{2,20}(?:[，,][\p{Script=Han}、]{1,16})?[。！？；!?;]/u.exec(following)?.[0];
  if (!line || ((half || passage.work) && /[，,]/u.test(line))) return;
  return { ...hit, quote: line, quoteStart: range.end + spaces };
}

// A verified head is possible only for a complete original or an
// unambiguous request for the line immediately before or after it.
export async function readerQuotation(seed: string, scope: ContentScope): Promise<ReaderQuotation> {
  if (seed.length > 120 || scope.unavailable.length) return {};
  const text = seed.trim();
  const request = adjacentLineRequest(text);
  const quoted = explicitOpenQuotation(text);
  const whole = !quoted || text.match(quotation)?.[0] === text;
  const cue = request?.cue ?? quoted ?? (/^[\p{Script=Han}，。！？；：、,.!?;:\p{Z}\t]+$/u.test(text) ? quotationCue(text) : undefined);
  if (!cue) return {};
  const result = await resolveCue(cue, scope);
  if (request) {
    const readLine = request.previous ? previousLine : nextLine;
    const adjacent = 'hit' in result && readLine(result.hit, request.half);
    return adjacent ? { adjacent } : { resolution: result };
  }
  if ('hit' in result) return whole ? {
    direct: { ...result.hit, quote: readingLine(result.hit), quoteStart: result.hit.range.start },
  } : { resolution: result };
  if (result.reason === 'missing' && scope.packIds.includes('poetry')) {
    const comparison = await nearbyCouplet(cue.key, scope.versions.poetry, whole);
    if (comparison) {
      const pair = comparison.whole && versePair(cue.text) && versePair(comparison.phrase);
      if (pair) comparison.pair = pair;
      return { comparison };
    }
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
  let hit: OpenSeedQuote | undefined;
  let fragments = 0;
  const verify = (passages: readonly PassageRecord[]) => {
    for (const passage of passages) {
      if (pivot && !passage.text.includes(pivot)) continue;
      phrase.lastIndex = 0;
      for (let match = phrase.exec(passage.text); match; match = phrase.exec(passage.text)) {
        const start = match.index, last = phrase.lastIndex;
        // Resume after one whole glyph to count overlapping occurrences.
        phrase.lastIndex = start + (passage.text.codePointAt(start)! > 0xffff ? 2 : 1);
        const text = passage.text.slice(start, last);
        const before = passage.text.slice(0, start).replace(/[\p{Z}\t]+$/u, '');
        const after = passage.text.slice(last).replace(/^[\p{Z}\t]+/u, '');
        const punctuation = /^[\p{P}]+/u.exec(passage.text.slice(last))?.[0] ?? '';
        const end = last + punctuation.length;
        const original = passage.text.slice(start, end);
        if (end - start > 80 || paragraphBreak.test(text) ||
            (before && !clauseBoundary.test(before.at(-1)!)) || (after && !clauseBoundary.test(after[0]!)) ||
            normalize(original.replace(separators, '')) !== cue.key) {
          fragments++;
          continue;
        }
        // Embedded fragments cannot compete with a complete clause, in
        // either order. Still count every bounded position across packs.
        if (hit) return true;
        const script = original.replace(separators, '') !== suppliedLetters;
        const marks = normalize(original) !== suppliedNormalized;
        hit = { passage, range: { sourceId: passage.id, corpusVersion: passage.corpusVersion, textHash: passage.textHash, start, end,
          match: marks ? (script ? 'punctuation-and-script' : 'punctuation') : (script ? 'script' : 'exact') } };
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
  if (hit) {
    const { passage } = hit;
    if (/[\p{Co}\uFFFD]/u.test(passage.text) || (!passage.work && !(await flowCorpus()).includes(passage))) {
      return { reason: 'unavailable' };
    }
    return { hit };
  }
  return { reason: fragments > 1 ? 'ambiguous' : fragments ? 'unbounded' : 'missing' };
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
