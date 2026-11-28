import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { betaCaps, betaModelCeiling, betaPaceDelay, betaParentMatches, betaScopeMatches, betaSnapshot,
  claimBetaOwner, loadBetaCohort, loadBetaPoetry, preloadBetaSnapshot, sourceRestartFor, stageTimingKeys, summarizeBeta } from './probe-flow-beta.mjs';
import { browserProbeScript, hitButton, requestMatches, stageTimingEvidence, trustedBlank, verifiedExpiration } from './probe-flow-public.mjs';

const load = file => readFileSync(new URL('../' + file, import.meta.url));
const core = new Map(load('data/rysxguji/guji-core-v1.jsonl').toString().trim().split('\n').map(line => {
  const row = JSON.parse(line);
  return [row.id, row];
}));
const release = { corpusVersion: 'guji-core-v1', commit: 'a'.repeat(40) };
const poetry = await loadBetaPoetry(load);
const cohort = await loadBetaCohort(release, core, poetry);
const timings = Object.fromEntries(stageTimingKeys.map((key, index) => [key, index + 1]));
const validStages = { status: 'valid', ms: timings };
const passing = (word, rawReadable = 5000, normalizedReadable = rawReadable) => ({ position: word.id, outcome: 'pass',
  ms: { rawReadable, normalizedReadable }, arrivalMode: 'auto', stageTiming: validStages });

test('locks 20 distinct words across four canonical openings and P1–P3 across three poetry authorities', async () => {
  assert.equal(cohort.length, 23);
  assert.deepEqual(cohort.slice(-3).map(word => [word.id, word.word, word.selection.start, word.selection.end]),
    [['P1', '城', 6, 7], ['P2', '海內存知己', 26, 31], ['P3', '月', 0, 1]]);
  assert.equal(cohort.filter(word => word.wireOperation === 'branch').length, 5);
  assert.equal(cohort.filter(word => word.wireOperation === 'open/restartFrom').length, 18);
  assert.equal(new Set(cohort.slice(0, 20).map(word => word.sourceId)).size, 4);
  assert.equal(new Set(cohort.slice(0, 20).map(word => word.word)).size, 20);
  for (const word of cohort) {
    const record = betaSnapshot(word, (word.pack === 'poetry' ? poetry.rows : core).get(word.sourceId));
    assert.ok(betaParentMatches(record.chain.frames[0], word));
    assert.ok(betaScopeMatches(record.chain.contentScope, word));
    record.chain.frames[0].quoteStart++;
    assert.equal(betaParentMatches(record.chain.frames[0], word), false);
  }
  const fixed = JSON.parse(load('docs/qa/flow-blind/2026-11-29-beta-baseline.json'));
  fixed.core[2].points[2].end++;
  await assert.rejects(loadBetaCohort(release, core, poetry, fixed), /UTF-16 word position/);
});

test('permits exact wire identities and bounds serialized requests before a click', () => {
  const word = cohort.at(-2);
  const restartFrom = sourceRestartFor(word);
  const permit = { op: 'restart', restartFrom, selection: word.selection, packs: word.packs };
  const wire = { op: 'open', requestId: 'fixture', graph: true, seed: '', contentPacks: word.packs, restartFrom, selection: word.selection };
  assert.ok(requestMatches(wire, permit));
  for (const change of [{ prefetch: true }, { seed: 'x' }, { rebaseFrom: {} }, { chainId: 'another reader' },
    { contentPacks: ['core'] }, { restartFrom: { ...restartFrom, quoteStart: 0 } }, { selection: { ...word.selection, end: 30 } }]) {
    assert.equal(requestMatches({ ...wire, ...change }, permit), false);
  }
  assert.deepEqual(betaCaps, { session: 23, open: 23, branch: 23 });
  assert.deepEqual(betaModelCeiling, { routine: 79, maximum: 107 });
  assert.equal(betaPaceDelay([0, 2, 4, 6, 10, 12], 30), 0);
  assert.equal(betaPaceDelay([0, 2, 4, 6, 10, 12, 14, 16], 30), 59997);
  assert.equal(betaPaceDelay([0, 2, 4, 6, 10, 12, 14, 16], 60026), 0);
});

test('requires a witnessed denominator, terminal phase metadata, complete success timings and zero service errors', () => {
  const report = { cohort, roots: {}, attempts: cohort.map(word => passing(word)) };
  report.attempts[0] = passing(cohort[0], 9500, 8900);
  assert.equal(summarizeBeta(report).gate, 'pass');
  assert.equal(summarizeBeta(report).core.rawReadableMs.max, 9500);
  assert.equal(summarizeBeta(report).core.normalizedReadableMs.max, 8900);
  assert.equal(summarizeBeta(report).core.phases.planMs.p50, 1);
  report.attempts[0].ms.normalizedReadable = 9001;
  assert.equal(summarizeBeta(report).gate, 'fail');
  report.attempts[0] = { position: 'C01', outcome: 'relation_failure', stageTiming: { status: 'valid', ms: { ...timings, reviewToFirstQuoteMs: null } } };
  for (let i = 1; i < 5; i++) report.attempts[i] = { position: cohort[i].id, outcome: 'relation_failure', stageTiming: validStages };
  assert.equal(summarizeBeta(report).core.outcomes.pass, 15);
  assert.equal(summarizeBeta(report).gate, 'fail');
  report.attempts[1] = passing(cohort[1]);
  assert.equal(summarizeBeta(report).gate, 'pass');
  report.attempts[2] = { position: 'C03', outcome: 'service_error' };
  assert.equal(summarizeBeta(report).checks.noServiceErrors, false);
  report.attempts[3] = { ...passing(cohort[3]), stageTiming: { status: 'absent' } };
  assert.equal(summarizeBeta(report).gate, 'incomplete');
  assert.deepEqual(summarizeBeta(report).core.missingStageMetadata, ['C04']);
  report.attempts.pop();
  assert.equal(summarizeBeta(report).poetry.denominator, 3);
  assert.equal(summarizeBeta(report).poetry.outcomes.not_attempted, 1);
});

test('stops owner reuse across positions even when the expiry and signature change', () => {
  const claims = new Map();
  const ownerA = '7f48c96c-9c6a-40df-be02-3841e5841c62';
  const ownerB = 'c2479bc6-719b-4fa2-a9ff-1e8bf9aa741c';
  const token = (owner, expires, marker) => `${owner}.${expires}.${marker.repeat(43)}`;
  assert.equal(claimBetaOwner(claims, 'C01', token(ownerA, 1800000000, 'a')), 'accepted');
  assert.equal(claimBetaOwner(claims, 'C01', token(ownerA, 1800000001, 'b')), 'accepted');
  assert.equal(claimBetaOwner(claims, 'C02', token(ownerA, 1800000001, 'b')), 'duplicate');
  assert.equal(claimBetaOwner(claims, 'C01', token(ownerB, 1800000001, 'c')), 'changed');
  assert.equal(claimBetaOwner(claims, 'C02', 'malformed'), 'invalid');
  assert.equal(claimBetaOwner(claims, 'C02', token(ownerB, 1800000001, 'c')), 'accepted');
  assert.equal(claims.size, 2);
  assert.ok([...claims.values()].every(key => /^[0-9a-f]{64}$/.test(key)));
});

test('only accepts a single duration-only terminal report', () => {
  const done = { type: 'done', timings };
  assert.deepEqual(stageTimingEvidence({ events: [{ event: done }] }), validStages);
  assert.deepEqual(stageTimingEvidence({ events: [{ event: { ...done, timings: { ...timings, word: '止' } } }] }), { status: 'invalid' });
  assert.deepEqual(stageTimingEvidence({ events: [{ event: done }, { event: { type: 'progress' } }] }), { status: 'invalid' });
});

const localOrigin = process.env.FLOW_BETA_TEST_ORIGIN;
test('real browser heading recovers an authentic local stale response and measures a local fixture result in both scopes',
  { skip: !localOrigin, timeout: 120_000 }, async () => {
    assert.match(localOrigin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const url = localOrigin + '/InfiDao';
    const browser = await chromium.launch({ headless: true });
    const projection = { source: load('src/lib/flow-browser/classic-display-projector.cjs').toString(),
      data: JSON.parse(load('src/lib/flow-browser/classic-display.generated.json')) };
    try {
      for (const word of [cohort.find(word => word.id === 'C06'), cohort.find(word => word.id === 'P2')]) {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3,
          reducedMotion: 'reduce', serviceWorkers: 'block' });
        try {
          const page = await context.newPage();
          await page.addInitScript({ content: browserProbeScript(1000, projection) });
          const record = betaSnapshot(word, (word.pack === 'poetry' ? poetry.rows : core).get(word.sourceId));
          const parent = record.chain.frames[0];
          const permits = [];
          let finish;
          const captured = new Promise(resolve => { finish = resolve; });
          await context.route('**/*', async route => {
            const request = route.request();
            const target = new URL(request.url());
            if (target.origin !== localOrigin) return route.abort();
            if (['GET', 'HEAD'].includes(request.method()) || target.pathname === '/api/flow/session') return route.continue();
            if (target.pathname !== '/api/flow') return route.abort();
            const body = request.postDataJSON();
            const permit = permits.find(item => requestMatches(body, item));
            if (!permit) return route.abort();
            permits.splice(permits.indexOf(permit), 1);
            if (body.op === 'branch') return route.continue();
            const expiredId = await page.evaluate(() => window.flowPublicProbe.calls.find(call => call.request.op === 'branch')?.request.requestId);
            assert.ok(await verifiedExpiration(page, expiredId));
            finish(body);
            // Stop the first potentially billable operation at the network boundary.
            // The following canonical browser-rendering fixture never reaches the server.
            const fixture = betaSnapshot(cohort[0], core.get(cohort[0].sourceId));
            const fixtureFrame = { ...fixture.chain.frames[0], reflection: '这是一条本地显示验证用回响。' };
            const fixtureChain = { ...fixture.chain, contentScope: record.chain.contentScope, frames: [fixtureFrame] };
            return route.fulfill({ contentType: 'application/x-ndjson', body: ['frame', 'done'].map(type =>
              JSON.stringify({ requestId: body.requestId, type, chain: fixtureChain, ...(type === 'done' ? { timings } : {}) })).join('\n') + '\n' });
          });
          await preloadBetaSnapshot(page, url, record, word.packs);
          await page.goto(url);
          const button = page.locator(`[data-flow-frame="${parent.id}"][data-flow-ready="true"] [data-flow-heading] button`).nth(word.buttonIndex);
          await button.waitFor({ state: 'visible', timeout: 30000 });
          assert.equal(await page.evaluate(() => history.state?.flowPathId), record.pathId);
          await trustedBlank(page);
          const anchorId = 'text:' + word.selection.start + ':' + word.selection.end;
          await page.evaluate(({ parent, word, anchorId, chainId }) => {
            const probe = window.flowPublicProbe;
            probe.target = { ...word, parentId: parent.id, chainId, anchorId, clickIndex: probe.clicks.length,
              restartFrom: { sourceId: word.sourceId }, cohort: true, beta: true,
              displayWord: probe.displayWord({ fullText: parent.fullText, ...word.selection, word: word.word }) };
          }, { parent, word, anchorId, chainId: record.chain.chainId });
          permits.push({ op: 'branch', selection: word.selection, parentId: parent.id, chainId: record.chain.chainId, packs: word.packs },
            { op: 'restart', selection: word.selection, restartFrom: sourceRestartFor(word), packs: word.packs });
          await hitButton(page, button);
          let expiry;
          try {
            await page.waitForFunction(() => window.flowPublicProbe.calls.some(call => call.request.op === 'branch' && call.end),
              null, { timeout: 25000 });
            expiry = await page.evaluate(() => window.flowPublicProbe.calls.find(call => call.request.op === 'branch'));
            assert.equal(expiry.events.at(-1)?.event.code, 'CHAIN_EXPIRED');
            await page.waitForFunction(() => window.flowPublicProbe.calls.some(call => call.request.restartFrom), null, { timeout: 15000 });
          } catch (error) {
            const info = await page.evaluate(() => ({ calls: window.flowPublicProbe.calls.map(call => ({ op: call.request.op,
              status: call.status, code: call.code, events: call.events.map(e => e.event.type + ':' + (e.event.code || '')) })),
              clicks: window.flowPublicProbe.clicks.map(click => click.kind), text: document.querySelector('[data-flow-stream]')?.textContent?.slice(-80) }));
            throw new Error(JSON.stringify(info), { cause: error });
          }
          assert.deepEqual((await captured).selection, word.selection);
          assert.ok(await page.evaluate(() => window.flowPublicProbe.clicks.some(click => click.kind === 'word' && click.trusted) &&
            Number.isFinite(window.flowPublicProbe.target.mouseAt)));
          assert.equal(permits.length, 0);
          await page.waitForFunction(() => window.flowPublicProbe.target.visual || window.flowPublicProbe.target.goAvailable);
          if (await page.evaluate(() => !window.flowPublicProbe.target.visual)) {
            await hitButton(page, page.locator('[data-flow-arrival]').getByRole('button', { name: '去读', exact: true }));
          }
          await page.waitForFunction(() => window.flowPublicProbe.target.visual && window.flowPublicProbe.target.arrivalMode);
          const measured = await page.evaluate(() => ({ target: window.flowPublicProbe.target, call: window.flowPublicProbe.call() }));
          assert.ok(['auto', 'manual', 'already-readable'].includes(measured.target.arrivalMode));
          assert.ok(measured.target.visual.geometry.glyphs.visible);
          assert.ok(measured.target.visual.verifiedAt > measured.target.visual.at);
          assert.deepEqual(stageTimingEvidence(measured.call), validStages);
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  });
