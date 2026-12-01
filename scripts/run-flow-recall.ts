import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { resolveContentScope } from '@/lib/content/scope';
import { candidatesFor, findFlowPassage } from '@/lib/flow/candidates';
import { compactCandidates, type CandidateRange } from '@/lib/flow/context';
import type { PassageRecord } from '@/types';

const key = z.string().min(1);
const source = z.object({ sourceId: key, corpusVersion: key, textHash: key });
const evidence = source.extend({
  start: z.number().int().nonnegative(), end: z.number().int().positive(), quote: key,
});
const fixture = z.object({
  cases: z.array(z.object({
    id: key,
    cohort: key.optional(), work: key.optional(), relationship: key.optional(),
    op: z.enum(['open', 'branch', 'next']),
    terms: z.array(key),
    focus: z.string(),
    scope: z.tuple([z.literal('core')]).rest(z.literal('poetry')).refine(scope => scope.length <= 2),
    exclude: z.array(key).default([]),
    force: z.object({ sourceId: key, quote: key }).optional(),
    previousQuotes: z.array(key).default([]),
    semantics: z.array(z.object({
      id: key, corpusVersion: key, textHash: key, promptVersion: key,
      text: z.string(), updated: z.number(), contentScope: key.optional(),
    }).transform(({ contentScope, ...entry }) => ({ ...entry, ...(contentScope ? { contentScope } : {}) }))).default([]),
    gold: z.array(z.array(evidence).min(1)),
  })).min(1),
});

type Gold = z.infer<typeof evidence>;
export type RecallCase = z.infer<typeof fixture>['cases'][number];
const matchesSource = (candidate: CandidateRange, gold: Gold) =>
  candidate.sourceId === gold.sourceId && candidate.corpusVersion === gold.corpusVersion && candidate.textHash === gold.textHash;

const contains = (candidate: CandidateRange, gold: Gold) =>
  matchesSource(candidate, gold) && candidate.start <= gold.start && candidate.end >= gold.end;

const splitsCharacter = (text: string, at: number) =>
  /[\uD800-\uDBFF]/u.test(text[at - 1] || '') && /[\uDC00-\uDFFF]/u.test(text[at] || '');

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

function validateGold(gold: Gold, passage: PassageRecord | undefined, verifyTextHash: boolean) {
  if (!passage || passage.id !== gold.sourceId || passage.corpusVersion !== gold.corpusVersion || passage.textHash !== gold.textHash) {
    throw new Error(`Invalid gold source identity: ${gold.sourceId}`);
  }
  if (verifyTextHash && digest(passage.text) !== gold.textHash) throw new Error(`Invalid gold authority digest: ${gold.sourceId}`);
  if (gold.start >= gold.end || gold.end > passage.text.length ||
      splitsCharacter(passage.text, gold.start) || splitsCharacter(passage.text, gold.end) ||
      passage.text.slice(gold.start, gold.end) !== gold.quote) {
    throw new Error(`Invalid gold UTF-16 range: ${gold.sourceId} [${gold.start}, ${gold.end})`);
  }
}

type GroupOutcome = 'hit12' | 'windowMiss' | 'shortlistMiss' | 'poolMiss';

export function scoreGoldGroup(gold: readonly Gold[], recalled: CandidateRange[], compact: CandidateRange[]): GroupOutcome {
  if (gold.some(item => compact.some(window => contains(window, item)))) return 'hit12';
  if (gold.some(item => compact.some(window => matchesSource(window, item)))) return 'windowMiss';
  if (gold.some(item => recalled.some(window => contains(window, item)))) return 'shortlistMiss';
  return 'poolMiss';
}

export function parseFlowRecall(raw: unknown) {
  const { cases } = fixture.parse(raw);
  if (new Set(cases.map(item => item.id)).size !== cases.length) throw new Error('Duplicate case ID');
  return cases;
}

type Scope = Awaited<ReturnType<typeof resolveContentScope>>;

async function resolveScope(item: RecallCase) {
  const scope = await resolveContentScope(item.scope);
  if (scope.unavailable.length) throw new Error(`Unavailable content pack: ${scope.unavailable.join(', ')}`);
  return scope;
}

export async function retrieveFlowCase(item: RecallCase, resolvedScope?: Scope) {
  const start = performance.now();
  const scope = resolvedScope ?? await resolveScope(item);
  const scopeReady = performance.now();
  const rows = await candidatesFor(item.terms, item.focus, new Set(item.exclude), item.force?.sourceId, item.semantics, scope.packIds);
  const poolReady = performance.now();
  const selection = compactCandidates(rows, item.terms, item.force, item.previousQuotes);
  const compact = selection.windows;
  const windowsReady = performance.now();
  const recalled = rows.map(row => ({ sourceId: row.id, corpusVersion: row.corpusVersion, textHash: row.textHash, start: 0, end: row.text.length }));
  return { scope, recalled, compact, selection, timings: { scope: scopeReady - start, pool: poolReady - scopeReady,
    window: windowsReady - poolReady, total: windowsReady - start } };
}

const packOf = (sourceId: string) => sourceId.startsWith('poetry-') ? 'poetry' as const : 'core' as const;

export function auditEvidence(gold: Gold[][], recalled: CandidateRange[], compact: CandidateRange[], forceId?: string) {
  const ordinal = (candidates: CandidateRange[], predicate: (candidate: CandidateRange) => boolean) => {
    const index = candidates.findIndex(predicate);
    return index < 0 ? null : index + 1;
  };
  return gold.flatMap((group, index) => (['core', 'poetry'] as const).flatMap(pack => {
    const inPack = group.filter(item => packOf(item.sourceId) === pack);
    if (!inPack.length) return [];
    const ordinary = inPack.filter(item => item.sourceId !== forceId);
    return [{ index, pack, outcome: ordinary.length ? scoreGoldGroup(ordinary, recalled, compact) : null,
      alternatives: inPack.map(item => ({ ...item, forced: item.sourceId === forceId,
        top40: ordinal(recalled, candidate => contains(candidate, item)),
        top12: ordinal(compact, candidate => contains(candidate, item)),
        sameSourceAt40: ordinal(recalled, candidate => candidate.sourceId === item.sourceId),
        sameIdentityAt12: ordinal(compact, candidate => matchesSource(candidate, item)),
        sameSourceAt12: ordinal(compact, candidate => candidate.sourceId === item.sourceId),
      })) }];
  }));
}

export async function evaluateFlowRecall(raw: unknown, detailed = false) {
  const cases = parseFlowRecall(raw);
  const results = [];
  for (const item of cases) {
    try {
      const scope = await resolveScope(item);
      for (const gold of item.gold.flat()) {
        const pack = packOf(gold.sourceId);
        if (!scope.packIds.includes(pack) && gold.sourceId !== item.force?.sourceId) {
          throw new Error(`Gold source is outside the retrieval scope: ${gold.sourceId}`);
        }
        validateGold(gold, await findFlowPassage(gold.sourceId, gold.corpusVersion), detailed);
      }
      const { recalled, compact, selection } = await retrieveFlowCase(item, scope);
      if (detailed && (recalled.length > 40 || compact.length > 12 || selection.input.length !== compact.length ||
          new Set(recalled.map(row => row.sourceId)).size !== recalled.length || new Set(compact.map(row => row.sourceId)).size !== compact.length)) {
        throw new Error('Production candidate limits or order contract differ');
      }
      const windows = detailed ? compact.map((window, index) => {
        const row = selection.passages[index]!, input = selection.input[index]!;
        if (input.sourceId !== window.sourceId || row.id !== window.sourceId || row.corpusVersion !== window.corpusVersion ||
            row.textHash !== window.textHash || digest(row.text) !== window.textHash ||
            window.start < 0 || window.end <= window.start || window.end > row.text.length ||
            !recalled.some(candidate => contains(candidate, { ...window, quote: input.text })) ||
            splitsCharacter(row.text, window.start) || splitsCharacter(row.text, window.end) ||
            input.text !== row.text.slice(window.start, window.end) ||
            ((row.work || input.excerptStart !== undefined) && input.excerptStart !== window.start)) {
          throw new Error(`Model input does not preserve source text and UTF-16 range: ${window.sourceId}`);
        }
        return { ...window, text: input.text };
      }) : undefined;
      const groups = item.gold.map((group, index) => {
        const ordinary = group.filter(gold => gold.sourceId !== item.force?.sourceId);
        const forced = group.filter(gold => gold.sourceId === item.force?.sourceId);
        return {
          index,
          ordinary: ordinary.length ? scoreGoldGroup(ordinary, recalled, compact) : null,
          forced: forced.length ? scoreGoldGroup(forced, recalled, compact) : null,
        };
      });
      const losses = { hit12: 0, windowMiss: 0, shortlistMiss: 0, poolMiss: 0 };
      for (const group of groups) if (group.ordinary) losses[group.ordinary]++;
      const denominator = Object.values(losses).reduce((sum, count) => sum + count, 0);
      const hit40 = denominator - losses.poolMiss, hit12 = losses.hit12;
      const metrics = denominator ? {
        hitAt40: Number(hit40 > 0), hitAt12: Number(hit12 > 0),
        recallAt40: hit40 / denominator, recallAt12: hit12 / denominator,
      } : null;
      results.push({
        id: item.id, op: item.op, scope, recalled, compact, groups, losses, metrics,
        forcedHead: item.force ? {
          sourceId: item.force.sourceId,
          inTop40: recalled.some(candidate => candidate.sourceId === item.force?.sourceId),
          inTop12: compact.some(candidate => candidate.sourceId === item.force?.sourceId),
        } : null,
        noApplicableEvidence: item.gold.length === 0,
        ...(detailed ? { cohort: item.cohort, work: item.work, relationship: item.relationship, windows,
          evidence: auditEvidence(item.gold, recalled, compact, item.force?.sourceId) } : {}),
      });
    } catch (error) {
      throw new Error(`Case ${item.id}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  const scored = results.flatMap(row => row.metrics ? [row.metrics] : []);
  const mean = (metric: keyof (typeof scored)[number]) =>
    scored.length ? scored.reduce((total, row) => total + row[metric], 0) / scored.length : null;
  return {
    summary: {
      cases: results.length, scoredCases: scored.length,
      noApplicableEvidence: results.filter(result => result.noApplicableEvidence).length,
      forcedOnlyEvidence: results.filter(result => !result.noApplicableEvidence && !result.metrics).length,
      hitAt40: mean('hitAt40'), hitAt12: mean('hitAt12'),
      macroRecallAt40: mean('recallAt40'), macroRecallAt12: mean('recallAt12'),
      losses: {
        poolMiss: results.reduce((sum, result) => sum + result.losses.poolMiss, 0),
        shortlistMiss: results.reduce((sum, result) => sum + result.losses.shortlistMiss, 0),
        windowMiss: results.reduce((sum, result) => sum + result.losses.windowMiss, 0),
      },
    },
    cases: results,
  };
}

async function main() {
  const [path, ...unexpected] = process.argv.slice(2);
  if (!path || unexpected.length) throw new Error('Usage: tsx scripts/run-flow-recall.ts <cases.json>');
  const raw: unknown = JSON.parse(await readFile(path, 'utf8'));
  console.log(JSON.stringify(await evaluateFlowRecall(raw), null, 2));
}

if (require.main === module) void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
