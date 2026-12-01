import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { loadavg } from 'node:os';
import { resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveContentScope } from '@/lib/content/scope';
import { findFlowPassage } from '@/lib/flow/candidates';
import type { CandidateRange } from '@/lib/flow/context';
import frozenPoints from '../docs/qa/flow-blind/2026-11-26-batch2-fixed-points.json';
import { servicePoints } from './flow-recall-service-points';
import { probe } from './probe-flow-same-poem';
import { evaluatePlanStability } from './run-flow-plan-stability';
import { auditEvidence, evaluateFlowRecall, parseFlowRecall, retrieveFlowCase } from './run-flow-recall';

const fixtureRoot = resolve(__dirname, '../docs/qa/flow-blind');
const heldOut = '2026-12-01-flow-recall-holdout-v1.json';
const heldOutHash = 'fd86133ea91ebe77d096419a1eec56563a1bee636f190452d0ae00605c50c415';
const literalPath = '2026-12-01-flow-literal-queries-v1.json';
const literalHash = 'd714e77f3587f2849f665a3789ae1a0638ad7aad294f9bcf592abe1628d3e125';
const paths = {
  heldOut, literal: literalPath, direct: '2026-11-25-recall-v1.json', points: '2026-11-26-batch2-fixed-points.json',
  contexts: '2026-11-25-plan-stability-contexts.json', plans: '2026-11-25-plan-stability-plans.json',
  judgments: '2026-11-25-plan-stability-review.json',
};
const bytes = (file: string) => readFileSync(resolve(fixtureRoot, file));
const json = (file: string) => JSON.parse(bytes(file).toString('utf8'));
const sha = (buffer: Buffer | string) => createHash('sha256').update(buffer).digest('hex');
const packs = ['core', 'poetry'] as const;
const timedSuites = ['holdout', 'literal'] as const;
type Pack = (typeof packs)[number];
type TimedSuite = (typeof timedSuites)[number];
type Row = Awaited<ReturnType<typeof evaluateFlowRecall>>['cases'][number];
type Timing = Awaited<ReturnType<typeof retrieveFlowCase>>['timings'];
const stages = ['scope', 'pool', 'window', 'total'] as const;
const hashResult = (row: { recalled: CandidateRange[]; compact: CandidateRange[] }) => sha(JSON.stringify([row.recalled, row.compact]));

function holdoutCases() {
  assert.equal(sha(bytes(heldOut)), heldOutHash, 'Frozen holdout digest differs');
  const cases = parseFlowRecall(json(heldOut));
  assert.deepEqual(cases.map(item => item.id), packs.flatMap(pack => Array.from({ length: 8 }, (_, i) =>
    `H-${pack === 'core' ? 'C' : 'P'}0${i + 1}`)));
  assert.equal(new Set(cases.map(item => item.work)).size, 16);
  return cases;
}

function literalCases() {
  assert.equal(sha(bytes(literalPath)), literalHash, 'Frozen known-quotation digest differs');
  const cases = parseFlowRecall(json(literalPath));
  assert.deepEqual(cases.map(item => item.id), packs.flatMap(pack => Array.from({ length: pack === 'core' ? 14 : 10 }, (_, i) =>
    `L-${pack === 'core' ? 'C' : 'P'}${String(i + 1).padStart(2, '0')}`)));
  return cases;
}

export function summarizePack(rows: Row[], pack: Pack) {
  const points = rows.flatMap(row => {
    const groups = row.evidence?.filter(group => group.pack === pack && group.outcome !== null) ?? [];
    if (!groups.length) return [];
    return [{ id: row.id, count: groups.length, at40: groups.filter(group => group.outcome !== 'poolMiss').length,
      at12: groups.filter(group => group.outcome === 'hit12').length }];
  });
  return { points: points.length, groups: points.reduce((count, point) => count + point.count, 0),
    hitAt40: points.filter(point => point.at40 > 0).length, hitAt12: points.filter(point => point.at12 > 0).length,
    macroAt40: points.length ? points.reduce((sum, point) => sum + point.at40 / point.count, 0) / points.length : null,
    macroAt12: points.length ? points.reduce((sum, point) => sum + point.at12 / point.count, 0) / points.length : null,
    misses: rows.flatMap(row => row.evidence?.filter(group => group.pack === pack && group.outcome !== 'hit12' && group.outcome !== null)
      .map(group => ({ point: row.id, work: row.work, ...group })) ?? []) };
}

function summarizeRecall(rows: Row[]) {
  const inputs = rows.flatMap(row => row.windows ?? []);
  return { packs: Object.fromEntries(packs.map(pack => [pack, summarizePack(rows, pack)])) as Record<Pack, ReturnType<typeof summarizePack>>,
    originalText: { checked: inputs.length, exact: inputs.length, byPack: Object.fromEntries(packs.map(pack => {
      const checked = inputs.filter(window => window.sourceId.startsWith('poetry-') === (pack === 'poetry')).length;
      return [pack, { checked, exact: checked }];
    })) }, cases: rows };
}

const isContained = (target: CandidateRange, rows: CandidateRange[]) => rows.some(candidate =>
  candidate.sourceId === target.sourceId && candidate.corpusVersion === target.corpusVersion && candidate.textHash === target.textHash &&
  candidate.start <= target.start && candidate.end >= target.end);
const splitsCharacter = (text: string, at: number) => /[\uD800-\uDBFF]/u.test(text[at - 1] || '') && /[\uDC00-\uDFFF]/u.test(text[at] || '');

async function serviceReplay() {
  const endpoint = 'https://offline-flow-recall.invalid/chat/completions';
  const original = globalThis.fetch;
  // This runs only inside a QA worker. Every fetch is intercepted and the
  // synthetic model key/config cannot select any real provider endpoint.
  process.env.FLOW_API_KEY = 'offline-recall-fixture';
  process.env.FLOW_BASE_URL = endpoint;
  process.env.FLOW_MODEL = 'offline-recall-fixture';
  delete process.env.FLOW_TIMINGS;
  const scope = await resolveContentScope(['core', 'poetry']);
  const points = frozenPoints.cases.filter(entry => entry.point && entry.group === 'poetry');
  assert.deepEqual(points.map(entry => entry.id), ['P1', 'P2', 'P3']);
  const derived = await servicePoints(holdoutCases());
  const results = [];
  try {
    for (const entry of [...points, ...derived]) {
      let observation: Parameters<NonNullable<Parameters<typeof probe>[4]>>[0] | undefined;
      const observed = () => { assert.ok(observation, 'Expected actual runFlow retrieval observation'); return observation; };
      let exactInput = 0;
      let calls = 0;
      let fixtureFailure: { error: unknown } | undefined;
      const reflection = '这处原句把前一联已有的意象推进到另一层景象，新的读法要从眼前具体的物象与次序来核对。';
      globalThis.fetch = async (url, init) => {
        try {
          assert.equal(url, endpoint, 'Offline fixture forbids every external fetch');
          calls++;
          const body = JSON.parse(String(init?.body));
          const payload = JSON.parse(body.messages[1].content);
          let output;
          if (Array.isArray(payload.candidates)) {
            const { compact } = observed();
            assert.equal(payload.candidates.length, compact.length);
            for (const [index, candidate] of payload.candidates.entries()) {
              const window = compact[index]!;
              const passage = await findFlowPassage(window.sourceId, window.corpusVersion);
              assert.ok(passage && passage.id === window.sourceId && passage.corpusVersion === window.corpusVersion &&
                passage.textHash === window.textHash && sha(passage.text) === window.textHash);
              assert.ok(Number.isInteger(window.start) && Number.isInteger(window.end) && window.start >= 0 &&
                window.end > window.start && window.end <= passage.text.length &&
                !splitsCharacter(passage.text, window.start) && !splitsCharacter(passage.text, window.end));
              assert.equal(candidate.sourceId, window.sourceId);
              if (passage.work || candidate.excerptStart !== undefined) assert.equal(candidate.excerptStart, window.start);
              assert.equal(candidate.text, passage.text.slice(window.start, window.end));
              exactInput++;
            }
            const evidence = entry.evidence.find(evidence => isContained(evidence, [...compact]));
            output = { frames: evidence ? [{ sourceId: evidence.sourceId, quote: evidence.text,
              quoteStart: evidence.start, meaning: '', reflection, relevance: .95, anchors: [] }] : [] };
          } else if (Array.isArray(payload.frames)) {
            output = { frames: [{ id: payload.frames[0].id, relevant: true, advance: '另一层景象承接前句的阅读角度', meaning: '', reflection, anchorIds: [] }] };
          } else output = { sense: '诗句中的具体意象', direction: entry.need, terms: entry.terms };
          return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });
        } catch (error) {
          fixtureFailure ??= { error };
          throw error;
        }
      };
      const delivery = await probe(entry, scope, endpoint, findFlowPassage, value => { observation = value; });
      if (fixtureFailure) throw new Error(`Offline service evidence assertion failed for ${entry.id}`, { cause: fixtureFailure.error });
      const retrieval = observed();
      const recalled = [...retrieval.recalled], compact = [...retrieval.compact];
      const gold = entry.evidence.map(row => [{ ...row, quote: row.text }]);
      const { sourceId, corpusVersion, textHash, start, end, text } = entry.point!;
      results.push({ id: entry.id, path: 'branch' as const, recalled, compact, evidence: auditEvidence(gold, recalled, compact),
        parent: { sourceId, corpusVersion, textHash, start, end, text, selection: delivery.selection, word: delivery.word },
        sameWorkTop12: delivery.ownWindow, fixtureDelivery: { relation: delivery.relation, exact: delivery.exactFrozenEvidence,
          error: delivery.error, final: delivery.final, fixtureCalls: calls }, originalModelInputs: exactInput, externalCalls: 0 });
    }
  } finally { globalThis.fetch = original; }
  return { historical: results.slice(0, points.length), derived: results.slice(points.length) };
}

async function quality() {
  const holdout = summarizeRecall((await evaluateFlowRecall({ cases: holdoutCases() }, true)).cases);
  const literal = summarizeRecall((await evaluateFlowRecall({ cases: literalCases() }, true)).cases);
  const fixedPlans = summarizeRecall((await evaluateFlowRecall(json(paths.direct), true)).cases);
  const fixedPoints = summarizeRecall((await evaluateFlowRecall({ cases: frozenPoints.cases.map(point => ({
    ...point, focus: point.need, previousQuotes: point.prior.map(row => row.text),
    gold: point.evidence.map(row => [{ ...row, quote: row.text }]),
  })) }, true)).cases);
  const contexts = json(paths.contexts) as { cases: Array<{ id: string; recall: Record<string, unknown> }> };
  const replay = await evaluatePlanStability(bytes(paths.contexts), json(paths.plans));
  assert.equal(replay.summary.succeeded, 18);
  const plans = summarizeRecall((await evaluateFlowRecall({ cases: replay.cases.flatMap(point => point.runs.flatMap(run => run.status === 'ok' ? [{
    ...contexts.cases.find(item => item.id === point.id)!.recall, id: `${point.id}/${run.repeat}`, terms: run.terms, focus: run.focus,
  }] : [])) }, true)).cases);
  const review = json(paths.judgments) as { sampleWindowReview: Array<{ caseId: string; repeat: number; verdict: string;
    evidence: CandidateRange[] }> };
  const uniqueD = review.sampleWindowReview.filter(row => row.verdict === 'D' && row.evidence.length === 1).map(row => {
    const id = `${row.caseId}/${row.repeat}`;
    const point = plans.cases.find(item => item.id === id);
    assert.ok(point, 'Previously scored D case is missing');
    return { id, evidence: row.evidence[0]!, present: isContained(row.evidence[0]!, point.compact) };
  });
  const service = await serviceReplay();
  return { directRetrieval: { holdout, literal, fixedPlans, fixedPoints, sixByThree: plans },
    serviceOnRetrieval: service.historical, derivedOnRetrieval: service.derived, uniqueD };
}

const percentiles = (values: number[]) => {
  const sorted = [...values].sort((left, right) => left - right);
  const at = (quantile: number) => sorted[Math.ceil(sorted.length * quantile) - 1] ?? null;
  return { count: sorted.length, p50: at(.5), p95: at(.95) };
};
const stageSummary = (times: Timing[]) => Object.fromEntries(stages.map(stage =>
  [stage, percentiles(times.map(sample => sample[stage]))])) as Record<(typeof stages)[number], ReturnType<typeof percentiles>>;

async function warm(rounds: number) {
  const cases = [...holdoutCases(), ...literalCases()];
  const points = new Map<string, { hash: string; times: Timing[] }>();
  for (const item of cases) points.set(item.id, { hash: hashResult(await retrieveFlowCase(item)), times: [] });
  for (let index = 0; index < rounds; index++) {
    for (const item of cases) {
      const { timings, ...result } = await retrieveFlowCase(item);
      const point = points.get(item.id)!;
      assert.equal(hashResult(result), point.hash, `Candidate order or window changed on warm pass ${item.id}/${index + 1}`);
      point.times.push(timings);
    }
  }
  const byPack = (prefix?: 'H-' | 'L-') => Object.fromEntries(packs.map(pack => [pack, stageSummary(cases.filter(item =>
    (!prefix || item.id.startsWith(prefix)) && item.scope.includes('poetry') === (pack === 'poetry'))
    .flatMap(item => points.get(item.id)!.times))])) as Record<Pack, ReturnType<typeof stageSummary>>;
  return { rounds, byPack: byPack(), bySuite: { holdout: byPack('H-'), literal: byPack('L-') },
  cases: [...points].map(([id, { hash, times }]) => ({ id, hash, stages: stageSummary(times), samples: times })) };
}

function runWorker<T>(root: string, worker: string, warmRounds: number) {
  const start = performance.now();
  const bytes = execFileSync(process.execPath, [...process.execArgv, __filename, '--worker', worker, '--warm', String(warmRounds)], {
    cwd: root, env: { ...process.env, TSX_TSCONFIG_PATH: resolve(root, 'tsconfig.json') }, maxBuffer: 24 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'], timeout: 180000,
  });
  return { result: JSON.parse(bytes.toString()) as T, processMs: performance.now() - start };
}

function runtimeIdentity(root: string) {
  const git = (args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  const runtimeDirs = ['src/lib/data', 'src/lib/search', 'src/lib/flow', 'src/lib/content', 'src/types', 'shared/content', 'shared/flow',
    'data', 'tsconfig.json', 'package-lock.json'];
  const files = git(['ls-files', '--', ...runtimeDirs]).split('\n').filter(Boolean);
  const fingerprint = createHash('sha256');
  for (const path of files) fingerprint.update(path).update('\0').update(bytesAt(root, path));
  return { commit: git(['rev-parse', 'HEAD']), runtimeSha256: fingerprint.digest('hex'), runtimeChanged: git(['status', '--porcelain', '--', ...runtimeDirs]) !== '' };
}
const bytesAt = (root: string, path: string) => readFileSync(resolve(root, path));

type Quality = Awaited<ReturnType<typeof quality>>;
type Warm = Awaited<ReturnType<typeof warm>>;
type Cold = { id: string; timings: Timing; cpuMs: number; hash: string; processMs: number };
function lostCoverage(before: Array<Pick<Row, 'id' | 'evidence'>>, after: Array<Pick<Row, 'id' | 'evidence'>>) {
  return before.flatMap(row => {
    const candidate = after.find(item => item.id === row.id);
    return (row.evidence ?? []).flatMap(group => {
      const next = candidate?.evidence?.find(item => item.index === group.index && item.pack === group.pack)?.outcome;
      if (!group.outcome || group.outcome === 'poolMiss' || next && next !== 'poolMiss' && (group.outcome !== 'hit12' || next === 'hit12')) return [];
      return [{ id: row.id, group: group.index, pack: group.pack, before: group.outcome, after: next ?? null }];
    });
  });
}

function compare(base: Quality, candidate: Quality) {
  const prior = base.directRetrieval.holdout.packs, next = candidate.directRetrieval.holdout.packs;
  const deltas = Object.fromEntries(packs.map(pack => [pack, { hitAt40: next[pack].hitAt40 - prior[pack].hitAt40,
    macroAt40: (next[pack].macroAt40 ?? 0) - (prior[pack].macroAt40 ?? 0), hitAt12: next[pack].hitAt12 - prior[pack].hitAt12,
    macroAt12: (next[pack].macroAt12 ?? 0) - (prior[pack].macroAt12 ?? 0),
    reachesGain: prior[pack].hitAt12 === prior[pack].points
      ? (next[pack].macroAt12 ?? 0) - (prior[pack].macroAt12 ?? 0) >= .05
      : next[pack].hitAt12 - prior[pack].hitAt12 >= 2,
    holds: next[pack].hitAt40 >= prior[pack].hitAt40 && (next[pack].macroAt40 ?? 0) >= (prior[pack].macroAt40 ?? 0) &&
      next[pack].hitAt12 >= prior[pack].hitAt12 && (next[pack].macroAt12 ?? 0) >= (prior[pack].macroAt12 ?? 0) }])) as Record<Pack, {
      hitAt40: number; macroAt40: number; hitAt12: number; macroAt12: number; reachesGain: boolean; holds: boolean;
    }>;
  const lostUniqueD = base.uniqueD.filter(row => row.present && !candidate.uniqueD.some(next => next.id === row.id && next.present)).map(row => row.id);
  const samePoemHolds = candidate.serviceOnRetrieval.every(row => row.fixtureDelivery.exact && row.fixtureDelivery.relation === 'pass');
  const literal = Object.fromEntries(packs.map(pack => {
    const before = base.directRetrieval.literal.packs[pack], after = candidate.directRetrieval.literal.packs[pack];
    return [pack, { hitAt40: after.hitAt40 - before.hitAt40, hitAt12: after.hitAt12 - before.hitAt12,
      macroAt40: (after.macroAt40 ?? 0) - (before.macroAt40 ?? 0), macroAt12: (after.macroAt12 ?? 0) - (before.macroAt12 ?? 0) }];
  })) as Record<Pack, { hitAt40: number; hitAt12: number; macroAt40: number; macroAt12: number }>;
  const lostSemanticEvidence = lostCoverage(base.directRetrieval.holdout.cases, candidate.directRetrieval.holdout.cases);
  const lostServiceEvidence = lostCoverage(base.derivedOnRetrieval, candidate.derivedOnRetrieval);
  const lostServiceDeliveries = base.derivedOnRetrieval.filter(row => row.fixtureDelivery.relation === 'pass' && row.fixtureDelivery.exact &&
    !candidate.derivedOnRetrieval.some(next => next.id === row.id && next.fixtureDelivery.relation === 'pass' && next.fixtureDelivery.exact))
    .map(row => row.id);
  const changed = Object.entries(base.directRetrieval).flatMap(([suite, report]) => report.cases.flatMap(row => {
    const after = candidate.directRetrieval[suite as keyof Quality['directRetrieval']].cases.find(item => item.id === row.id);
    return after && hashResult(after) === hashResult(row) ? [] : [{ suite, id: row.id }];
  }));
  for (const suite of ['serviceOnRetrieval', 'derivedOnRetrieval'] as const) for (const row of base[suite]) {
    const after = candidate[suite].find(item => item.id === row.id);
    if (!after || hashResult(after) !== hashResult(row)) changed.push({ suite, id: row.id });
  }
  const noRegression = packs.every(pack => deltas[pack].holds) && !lostSemanticEvidence.length && !lostUniqueD.length &&
    !lostServiceEvidence.length && !lostServiceDeliveries.length && samePoemHolds;
  return { holdoutTop12: deltas, literal, lostSemanticEvidence, lostUniqueD, lostServiceEvidence, lostServiceDeliveries, samePoemHolds,
    changedOutputs: changed, qualityGate: packs.some(pack => deltas[pack].reachesGain) && noRegression,
    literalGate: packs.every(pack => literal[pack].hitAt12 >= 3) && noRegression };
}

async function main() {
  const { values } = parseArgs({ options: { base: { type: 'string' }, candidate: { type: 'string' }, 'quality-only': { type: 'boolean' },
    cold: { type: 'string', default: '10' }, warm: { type: 'string', default: '20' }, worker: { type: 'string' } } });
  const coldRuns = Number(values.cold), warmRounds = Number(values.warm);
  assert.ok(Number.isSafeInteger(coldRuns) && coldRuns >= 10 && coldRuns <= 100, 'Cold repeats must be 10–100');
  assert.ok(Number.isSafeInteger(warmRounds) && warmRounds >= 20 && warmRounds <= 100, 'Warm rounds must be 20–100');
  if (values.worker) {
    const checkout = realpathSync(process.cwd()) + sep;
    for (const moduleId of ['@/lib/flow/candidates', '@/lib/flow/context', '@/lib/flow/service', '@/lib/content/store']) {
      const runtime = realpathSync(require.resolve(moduleId));
      assert.ok(runtime.startsWith(checkout), `Production module resolved outside the chosen checkout: ${runtime}`);
    }
    globalThis.fetch = async () => { throw new Error('Fixed recall workers cannot access the network'); };
    if (values.worker === 'quality') return console.log(JSON.stringify(await quality()));
    if (values.worker === 'warm') return console.log(JSON.stringify(await warm(warmRounds)));
    const representative = /^(?:cold)-(holdout|literal)-(core|poetry)$/.exec(values.worker);
    assert.ok(representative);
    const literal = representative[1] === 'literal';
    const id = `${literal ? 'L' : 'H'}-${representative[2] === 'core' ? 'C' : 'P'}01`;
    const item = (literal ? literalCases() : holdoutCases()).find(item => item.id === id)!;
    const startedCPU = process.cpuUsage();
    const timing = await retrieveFlowCase(item);
    const cpu = process.cpuUsage(startedCPU);
    return console.log(JSON.stringify({ id: item.id, timings: timing.timings, cpuMs: (cpu.user + cpu.system) / 1000,
      hash: hashResult(timing) }));
  }
  const startedLoad = loadavg();
  const roots = [resolve(values.base || process.cwd()), ...(values.candidate ? [resolve(values.candidate)] : [])];
  const sides = roots.map(root => ({ root, identity: runtimeIdentity(root), cold: { holdout: { core: [], poetry: [] },
    literal: { core: [], poetry: [] } } as Record<TimedSuite, Record<Pack, Cold[]>> }));
  if (!values['quality-only']) for (let round = 0; round < coldRuns; round++) {
    for (const suite of timedSuites) for (const pack of packs) for (const side of round % 2 === 0 ? sides : sides.slice().reverse()) {
      const { result, processMs } = runWorker<Omit<Cold, 'processMs'>>(side.root, `cold-${suite}-${pack}`, warmRounds);
      side.cold[suite][pack].push({ ...result, processMs });
    }
  }
  const results = sides.map(side => {
    const warm = values['quality-only'] ? null : runWorker<Warm>(side.root, 'warm', warmRounds).result;
    const quality = runWorker<Quality>(side.root, 'quality', warmRounds).result;
    assert.deepEqual(runtimeIdentity(side.root), side.identity, 'Runtime changed during the benchmark');
    if (warm) for (const suite of timedSuites) for (const pack of packs) {
      const samples = side.cold[suite][pack];
      assert.equal(new Set(samples.map(sample => sample.hash)).size, 1, `Cold order differs for ${suite}/${pack}`);
      assert.equal(samples[0]!.hash, warm.cases.find(item => item.id === samples[0]!.id)?.hash);
    }
    const coldStats = (suite: TimedSuite, pack: Pack) => {
      const samples = side.cold[suite][pack];
      return { stages: stageSummary(samples.map(row => row.timings)), cpu: percentiles(samples.map(row => row.cpuMs)),
        process: percentiles(samples.map(row => row.processMs)), samples };
    };
    return { ...side.identity, cold: { holdout: { core: coldStats('holdout', 'core'), poetry: coldStats('holdout', 'poetry') },
      literal: { core: coldStats('literal', 'core'), poetry: coldStats('literal', 'poetry') } }, warm, quality };
  });
  const [base, candidate] = results;
  const comparison = base && candidate ? compare(base.quality, candidate.quality) : null;
  const performanceGate = base?.warm && candidate?.warm && comparison ? packs.map(pack => ({ pack,
    coldP95: Object.fromEntries(timedSuites.map(suite => [suite, [base.cold[suite][pack].stages.total.p95!, candidate.cold[suite][pack].stages.total.p95!]])),
    stages: stages.map(stage => {
      const before = base.warm!.byPack[pack][stage].p95!, after = candidate.warm!.byPack[pack][stage].p95!;
      const improvement = before > 0 ? (before - after) / before : 0;
      return { stage, before, after, improvement, meetsTarget: improvement >= .15 && comparison.changedOutputs.length === 0 &&
        timedSuites.every(suite => packs.every(pack => {
          const before = base.cold[suite][pack].stages.total.p95!, after = candidate.cold[suite][pack].stages.total.p95!;
          return after - before <= Math.max(5, before * .10);
        })) };
    }),
  })) : null;
  console.log(JSON.stringify({ protocol: 'flow-recall-baseline-v1', node: process.version, platform: process.platform, arch: process.arch,
    hostLoad: { started: startedLoad, finished: loadavg() },
    fixtureSha256: Object.fromEntries(Object.entries(paths).map(([key, file]) => [key, sha(bytes(file))])),
    coldRunsPerSuiteAndPack: values['quality-only'] ? 0 : coldRuns, warmRounds: values['quality-only'] ? 0 : warmRounds,
    base, candidate, comparison, performanceGate }, null, 2));
}

if (require.main === module) void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
