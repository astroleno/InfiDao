import type { PassageRecord } from '@/types';
import type { ContentPackId } from '@/lib/content/contracts';
import coreManifest from '../../../data/corpus-manifest.json';
import { supportWordSelection, type WordEvidence } from './word-evidence';
const { normalize: normalizePoetry } = require('../../../shared/content/text.cjs') as { normalize: (text: string) => string };

export const planningScopeGuidance = 'targetScope 是本次新目标的可用来源。terms 必须包含这些来源中可检索的原文短语。已读诗句可以作为理解起点；当 poetryEnabled=false 时，应将当前词义或问题转向 coreSources 中相近或可对照的原文，不再用唐宋诗句或来路原句反复检索。不要仅凭同字联系，不承诺一定存在合适目标。';
export function planningScope(contentPacks: ContentPackId[] = ['core']) {
  return { coreSources: Object.keys(coreManifest.works), poetryEnabled: contentPacks.includes('poetry') };
}

// The detailed modern decision guidance belongs to a reader's family question,
// not every later classical word or story mentioning a parent.
export function familyDecisionGuidance(seed: string) {
  if (!/(家人|父母|父亲|母亲|爸|妈|长辈|亲人|不孝)/u.test(seed) ||
    !/(决定|选择|自主|安排|替我|干涉|听从|服从|不孝)/u.test(seed)) return '';
  return '家庭自主必须在 reflection 正面回应今天的选择边界：由自己承担后果的个人选择，意见未被接受也不必自动放弃；涉及共同承担的事务则需协商。尊重、倾听和说明理由不等于交出决定权，不能默认以放弃选择换和气。meaning 负责必要古义；古书的特殊不从命情形不是现代人拥有个人选择的必要条件，不能暗示只有危害亲人等极端情形才可自主，也不能把个人偏好直接等同于义。原义若只是古代顺从规范，不能宣称它已经支持现代自主，尤其不能把“不违”等顺从用语改释为只是态度尊重。应选择更贴切的候选，或把现代引申与古义明确区分，明确称为今天的对照或应用，不假定年龄与法律身份。';
}

export function quotationKey(text: string) {
  return text.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu, '').replace(/缗蛮(?=黄鸟)/gu, '绵蛮');
}

function overlaps(key: string, original: string) {
  return original.includes(key) || key.includes(original);
}

export function repeatsQuotation(quote: string, previous: string[]) {
  const key = quotationKey(quote);
  return previous.some(text => overlaps(key, quotationKey(text)));
}

type QuoteLocation = { quote: string; quoteStart?: number };

// Keep the exact source bytes around a useful occurrence, including matches
// beyond a chapter's opening. Every quote is still checked against full text.
function excerptWindow(text: string, terms: string[], required: string | QuoteLocation = '', limit = 720, avoidKeys: string[] = []): { text: string; start: number; end: number } {
  if (avoidKeys.length && !required) {
    const regions: { text: string; start: number }[] = [];
    let start = 0;
    for (const match of text.matchAll(/[^。！？!?]+[。！？!?]*/gu)) {
      const key = quotationKey(match[0]);
      if (!avoidKeys.some(previous => overlaps(key, previous))) continue;
      if (match.index > start) regions.push({ text: text.slice(start, match.index), start });
      start = match.index + match[0].length;
    }
    if (start < text.length) regions.push({ text: text.slice(start), start });
    let best = { text: '', start: 0, end: 0 }, score = -1;
    for (const region of regions) {
      const excerpt = excerptWindow(region.text, terms, '', limit);
      if (quotationKey(excerpt.text).length < 2) continue;
      const next = terms.reduce((total, term) => total + (term && excerpt.text.includes(term) ? Math.min(term.length, 12) : 0), 0);
      if (next > score) {
        best = { text: excerpt.text, start: region.start + excerpt.start, end: region.start + excerpt.end };
        score = next;
      }
    }
    return best;
  }
  if (text.length <= limit) return { text, start: 0, end: text.length };
  const literal = typeof required === 'string' ? required : required.quote;
  const at = typeof required === 'string' ? undefined : required.quoteStart;
  const requiredAt = at !== undefined && text.slice(at, at + literal.length) === literal ? at : literal ? text.indexOf(literal) : -1;
  const termsToFind = [...new Set(terms.filter(term => term.trim().length > 0))].slice(0, 24);
  const positions: number[] = [];
  for (const term of termsToFind) {
    let at = text.indexOf(term), count = 0;
    while (at >= 0 && count++ < 12) {
      positions.push(at); at = text.indexOf(term, at + term.length);
    }
  }
  const windowAt = (at: number, length = 0) => {
    let start = Math.max(0, at - Math.floor((limit - length) / 2));
    const end = Math.min(text.length, start + limit);
    start = Math.max(0, end - limit);
    // Avoid returning half a surrogate pair at either boundary.
    if (/[\uDC00-\uDFFF]/u.test(text[start] || '')) start++;
    const stop = /[\uD800-\uDBFF]/u.test(text[end - 1] || '') ? end - 1 : end;
    return { text: text.slice(start, stop), start, end: stop };
  };
  if (requiredAt >= 0) return windowAt(requiredAt, literal.length);
  let best = windowAt(0), score = -1;
  for (const at of positions.length ? positions : [0]) {
    const excerpt = windowAt(at);
    const next = termsToFind.reduce((total, term) => total + (excerpt.text.includes(term) ? Math.min(term.length, 12) : 0), 0);
    if (next > score) { best = excerpt; score = next; }
  }
  return best;
}

export function sourceExcerpt(text: string, terms: string[], required: string | QuoteLocation = '', limit = 720, avoidQuotes: string[] = []) {
  return excerptWindow(text, terms, required, limit, avoidQuotes.map(quotationKey)).text;
}

export type CandidateRange = {
  sourceId: string; corpusVersion: string; textHash: string; start: number; end: number;
  selectedStart?: number;
};

export const CANDIDATE_EXCERPT_LIMIT = 480;

type Excerpt = ReturnType<typeof excerptWindow>;
type PoemExcerpt = Excerpt & { score: number; distance: number; backward: boolean };

export function comparePoemExcerpts(left: PoemExcerpt, right: PoemExcerpt) {
  return right.score - left.score || left.distance - right.distance || Number(left.backward) - Number(right.backward);
}

export function unreadPoemExcerpt(text: string, terms: string[], avoidQuotes: string[], origin: { start: number; end: number }): PoemExcerpt | undefined {
  const matches = [...new Set(terms.map(term => normalizePoetry(quotationKey(term))).filter(term => [...term].length >= 2))];
  const avoidKeys = avoidQuotes.map(quotationKey);
  let best: PoemExcerpt | undefined;
  for (const line of text.matchAll(/[^\r\n。！？!?]+[。！？!?]*/gu)) {
    const [text] = line, start = line.index, end = start + text.length;
    if (end > origin.start && start < origin.end) continue;
    const original = quotationKey(text);
    if (text.length > CANDIDATE_EXCERPT_LIMIT || avoidKeys.some(previous => overlaps(original, previous))) continue;
    const key = normalizePoetry(original);
    if ([...key].length < 2) continue;
    const score = matches.reduce((total, term) => total + (key.includes(term) ? [...term].length : 0), 0);
    const backward = end <= origin.start;
    const excerpt = { text, start, end, score, distance: backward ? origin.start - end : start - origin.end, backward };
    if (!best || comparePoemExcerpts(excerpt, best) < 0) best = excerpt;
  }
  return best;
}

export function compactCandidates(rows: PassageRecord[], terms: string[], head?: { sourceId: string } & QuoteLocation, avoidQuotes: string[] = [],
  samePoem?: { sourceId: string; excerpt: Excerpt }, openSeedQuote?: CandidateRange & { added: boolean }, word?: WordEvidence) {
  let recalled = rows;
  // Normalize history once per request, outside the sentence loop over all 40 sources.
  const avoidKeys = [...new Set(avoidQuotes.map(quotationKey))];
  const excerpts = new Map(rows.map(row => [row.id, row.id === samePoem?.sourceId ? samePoem.excerpt :
    excerptWindow(row.text, terms, row.id === head?.sourceId ? head : '', CANDIDATE_EXCERPT_LIMIT, avoidKeys)]));
  const quoteSource = !head && !samePoem && openSeedQuote && rows.find(row => row.id === openSeedQuote.sourceId &&
    row.textHash === openSeedQuote.textHash && row.corpusVersion === openSeedQuote.corpusVersion);
  rows = rows.filter(row => excerpts.get(row.id)?.text && !(openSeedQuote?.added && row === quoteSource));
  const selected: PassageRecord[] = [], seen = new Set<string>(), books = new Map<string, number>();
  const add = (row: PassageRecord) => {
    if (seen.has(row.id) || selected.length >= 12) return;
    selected.push(row); seen.add(row.id); books.set(row.source, (books.get(row.source) || 0) + 1);
  };
  const fixed = head && rows.find(row => row.id === head.sourceId);
  if (fixed) add(fixed);
  rows.slice(0, 6).forEach(add);
  for (const row of rows) if (!books.has(row.source)) add(row);
  for (const row of rows) if ((books.get(row.source) || 0) < 3) add(row);
  rows.forEach(add);
  if (word && !head && !openSeedQuote) {
    // Finish diversity ranking first. A new source must not push a literal
    // clue out of the shortlist merely because it comes from another book.
    const reference = word.reference;
    const added = reference && !excerpts.has(reference.sourceId) ? reference : undefined;
    if (added) excerpts.set(added.sourceId, excerptWindow(added.passage.text, [added.phrase], '', CANDIDATE_EXCERPT_LIMIT, avoidKeys));
    supportWordSelection(selected, rows, excerpts, terms, avoidQuotes, word);
    if (added && selected.includes(added.passage)) {
      recalled = [...recalled];
      if (recalled.length >= 40) {
        const slot = recalled.findLastIndex(row => !seen.has(row.id));
        recalled.splice(slot, 1);
      }
      recalled.push(added.passage);
    }
  }
  if (openSeedQuote && quoteSource) {
    const { start, end } = openSeedQuote;
    const source = quoteSource;
    if (source && start >= 0 && end > start && end <= source.text.length && end - start <= CANDIDATE_EXCERPT_LIMIT) {
      let first = Math.min(Math.max(0, start - Math.floor((CANDIDATE_EXCERPT_LIMIT - (end - start)) / 2)),
        Math.max(0, source.text.length - CANDIDATE_EXCERPT_LIMIT));
      let last = Math.min(source.text.length, first + CANDIDATE_EXCERPT_LIMIT);
      if (/[\uDC00-\uDFFF]/u.test(source.text[first] || '')) first++;
      if (/[\uD800-\uDBFF]/u.test(source.text[last - 1] || '')) last--;
      const index = selected.findIndex(row => row === source);
      if (index >= 0) selected.splice(index, 1);
      if (selected.length >= 12) selected.pop();
      selected.unshift(source);
      excerpts.set(source.id, { text: source.text.slice(first, last), start: first, end: last });
    }
  }
  const input = selected.map(row => {
    const { text, start } = excerpts.get(row.id)!;
    return { sourceId: row.id, source: row.source, chapter: row.chapter,
      text, ...(row.work ? { work: row.work, excerptStart: start } : {}) };
  });
  return {
    passages: selected, input, recalled,
    get windows(): CandidateRange[] {
      return selected.map(row => {
        const { start, end } = excerpts.get(row.id)!;
        return { sourceId: row.id, corpusVersion: row.corpusVersion, textHash: row.textHash, start, end };
      });
    },
  };
}
