import type { PassageRecord } from "@/types";
import {
  expandLocalQueryAliases,
  getLocalEmbeddingEvidenceTerms,
  getLocalEmbeddingStopTerms,
  getLocalTermIdfWeight,
} from "@/lib/search/local-embedding";

export interface LexicalCandidate extends PassageRecord {
  lexicalScore: number;
  matchedTerms: string[];
  evidenceScore: number;
  hasDomainEvidence: boolean;
}

interface QueryTerm {
  term: string;
  kind: "alias" | "phrase" | "source" | "idf" | "ngram" | "token";
  weight: number;
  domainEvidence: boolean;
}

const stopTerms = getLocalEmbeddingStopTerms();
const localEvidenceTerms = getLocalEmbeddingEvidenceTerms();
const localEvidenceTermMap = new Map(localEvidenceTerms.map((term) => [normalize(term.term), term]));

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function uniqueByTerm(values: QueryTerm[]): QueryTerm[] {
  const terms = new Map<string, QueryTerm>();

  for (const value of values) {
    const normalized = normalize(value.term);
    const existing = terms.get(normalized);

    if (!existing || value.weight > existing.weight || value.domainEvidence) {
      terms.set(normalized, {
        ...value,
        term: normalized,
        domainEvidence: existing?.domainEvidence === true || value.domainEvidence,
      });
    }
  }

  return Array.from(terms.values());
}

function tokenize(text: string): string[] {
  return Array.from(text.matchAll(/[\p{Script=Han}\p{Letter}\p{Number}]+/gu), (match) => match[0]);
}

function hanBigrams(text: string): string[] {
  return Array.from(text.matchAll(/\p{Script=Han}+/gu), (match) => match[0]).flatMap((segment) => {
    const characters = [...segment];

    return characters.slice(0, -1).map((character, index) => `${character}${characters[index + 1]}`);
  });
}

function termLength(term: string): number {
  return [...term].length;
}

function isStopped(term: string): boolean {
  return stopTerms.has(normalize(term));
}

function lexicalWeight(term: string): number {
  const idfWeight = getLocalTermIdfWeight(term);

  if (idfWeight > 0) {
    return Math.min(1.4, idfWeight / 2.4);
  }

  const length = termLength(term);

  if (length >= 4) {
    return 0.95;
  }

  if (length === 3) {
    return 0.7;
  }

  return 0.35;
}

function buildQueryTerms(query: string): QueryTerm[] {
  const expanded = normalize(expandLocalQueryAliases(query));
  const terms: QueryTerm[] = [];

  for (const evidence of localEvidenceTerms) {
    const normalizedTerm = normalize(evidence.term);

    if (expanded.includes(normalizedTerm)) {
      terms.push({
        term: normalizedTerm,
        kind: evidence.kind,
        weight: Math.max(1, evidence.weight / 2),
        domainEvidence: true,
      });
    }
  }

  for (const token of tokenize(expanded)) {
    const normalizedToken = normalize(token);
    const evidence = localEvidenceTermMap.get(normalizedToken);

    if (termLength(normalizedToken) >= 2 && !isStopped(normalizedToken)) {
      terms.push({
        term: normalizedToken,
        kind: evidence?.kind ?? "token",
        weight: evidence ? Math.max(1, evidence.weight / 2) : lexicalWeight(normalizedToken),
        domainEvidence: evidence !== undefined,
      });
    }
  }

  for (const bigram of hanBigrams(expanded)) {
    const normalizedBigram = normalize(bigram);
    const evidence = localEvidenceTermMap.get(normalizedBigram);

    if (termLength(normalizedBigram) >= 2 && !isStopped(normalizedBigram)) {
      terms.push({
        term: normalizedBigram,
        kind: evidence?.kind ?? "ngram",
        weight: evidence ? Math.max(1, evidence.weight / 2) : lexicalWeight(normalizedBigram),
        domainEvidence: evidence !== undefined,
      });
    }
  }

  return uniqueByTerm(terms).filter((term) => !isStopped(term.term));
}

// The index and the linear scan supply the same ordered matches. Compute
// query-wide weights once, even for phrases shared by hundreds of passages.
function passageScorer(terms: QueryTerm[]) {
  const keys = new Set(terms.map(({ term }) => term));
  const possibleWeight = terms.reduce((score, term) => score + term.weight, 0);
  return (passage: PassageRecord, matched: QueryTerm[]): LexicalCandidate | null => {
    if (!matched.length) return null;
    const exactSourceBoost = keys.has(normalize(passage.source)) || keys.has(normalize(passage.workTitle)) ? 0.2 : 0;
    const exactChapterBoost = keys.has(normalize(passage.chapter)) ? 0.12 : 0;
    let matchedWeight = 0, domainEvidenceWeight = 0, credibleMatchedWeight = 0, bestWeight = 0;
    for (const item of matched) {
      matchedWeight += item.weight;
      if (item.domainEvidence) domainEvidenceWeight += item.weight;
      if (item.domainEvidence || termLength(item.term) >= 3) credibleMatchedWeight += item.weight;
      bestWeight = Math.max(bestWeight, item.weight);
    }
    const hasDomainEvidence = domainEvidenceWeight >= 0.9 || exactSourceBoost > 0 || exactChapterBoost > 0;
    const coverageScore = matchedWeight / Math.max(1, possibleWeight);
    const credibleCoverageScore = credibleMatchedWeight / Math.max(1, possibleWeight);
    const bestTermScore = bestWeight / 1.4;
    const evidenceDensityScore = domainEvidenceWeight / Math.max(1, matchedWeight);
    const densityBoost = Math.min(0.18, Math.max(0, matched.length - 1) * 0.045);
    const unsupportedBigramOnly = !hasDomainEvidence && matched.length === 1 && matched[0]?.kind === "ngram";
    const rawScore =
      bestTermScore * 0.32 +
      coverageScore * 0.28 +
      credibleCoverageScore * 0.2 +
      evidenceDensityScore * 0.12 +
      densityBoost +
      exactSourceBoost +
      exactChapterBoost;
    const lexicalScore = unsupportedBigramOnly ? Math.min(0.18, rawScore) : Math.min(1, rawScore);

    return {
      ...passage,
      lexicalScore: Number(lexicalScore.toFixed(4)),
      matchedTerms: matched.map((term) => term.term),
      evidenceScore: Number((domainEvidenceWeight + exactSourceBoost + exactChapterBoost).toFixed(4)),
      hasDomainEvidence,
    };
  };
}

export function rankLexicalCandidates(corpus: PassageRecord[], query: string, limit: number): LexicalCandidate[] {
  const terms = buildQueryTerms(query);

  if (terms.length === 0) {
    return [];
  }

  const score = passageScorer(terms);
  return corpus
    .map((passage) => {
      const text = normalize(`${passage.source} ${passage.workTitle} ${passage.chapter} ${passage.text}`);
      return score(passage, terms.filter(({ term }) => text.includes(term)));
    })
    .filter((candidate): candidate is LexicalCandidate => candidate !== null)
    .sort(
      (left, right) =>
        right.lexicalScore - left.lexicalScore ||
        right.evidenceScore - left.evidenceScore ||
        left.id.localeCompare(right.id),
    )
    .slice(0, limit);
}

// Build once for an immutable corpus. Postings only narrow the scan: the exact
// scorer and tie-breakers still decide the results, including phrase matches.
export function buildLexicalIndex(corpus: PassageRecord[]) {
  const texts = corpus.map(row => normalize(`${row.source} ${row.workTitle} ${row.chapter} ${row.text}`));
  const postings = new Map<string, number[]>();
  texts.forEach((text, index) => {
    let previous = "";
    for (const character of text) {
      if (previous) {
        const pair = previous + character;
        const rows = postings.get(pair);
        // Input rows are visited in order, so the last posting also deduplicates this row.
        if (!rows) postings.set(pair, [index]);
        else if (rows[rows.length - 1] !== index) rows.push(index);
      }
      previous = character;
    }
  });
  function narrowestPair(chars: string[]) {
    let smallest: number[] | undefined;
    for (let i = 0; i < chars.length - 1; i++) {
      const rows = postings.get(chars[i]! + chars[i + 1]!);
      if (!rows) return [];
      if (!smallest || rows.length < smallest.length) smallest = rows;
    }
    return smallest;
  }
  const rank = (query: string, limit: number): LexicalCandidate[] => {
    const terms = buildQueryTerms(query), score = passageScorer(terms);
    const matches = new Map<number, QueryTerm[]>();
    for (const item of terms) {
      const chars = Array.from(item.term);
      const hits = narrowestPair(chars);
      // A bigram posting is already an exact match. Longer terms require
      // one substring check, and only in rows containing their rarest pair.
      const add = (index: number) => {
        if (chars.length !== 2 && !texts[index]!.includes(item.term)) return;
        const prior = matches.get(index);
        if (prior) prior.push(item);
        else matches.set(index, [item]);
      };
      if (hits) hits.forEach(add);
      else corpus.forEach((_, index) => add(index));
    }
    return Array.from(matches, ([index, matched]) => score(corpus[index]!, matched))
      .filter((candidate): candidate is LexicalCandidate => candidate !== null)
      .sort((a, b) => b.lexicalScore - a.lexicalScore || b.evidenceScore - a.evidenceScore || a.id.localeCompare(b.id))
      .slice(0, limit);
  };
  // A word comparison is optional. Reuse the existing postings and abstain
  // before decoding a common expression or scanning an entire corpus.
  const rareMatches = (term: string) => {
    const hits = narrowestPair(Array.from(term));
    if (!hits || hits.length > 24) return [];
    return hits.map(i => corpus[i]!).filter(row => row.text.includes(term));
  };
  return Object.assign(rank, { rareMatches });
}
