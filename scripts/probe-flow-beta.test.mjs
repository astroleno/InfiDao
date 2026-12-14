import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { betaCaps, betaModelCeiling, betaPaceDelay, betaParentMatches, betaScopeMatches, betaSnapshot,
  claimBetaOwner, loadBetaCohort, loadBetaPoetry, preloadBetaSnapshot, sourceRestartFor, stageTimingKeys, summarizeBeta } from './probe-flow-beta.mjs';
import { probePassageId, browserProbeScript, hitButton, requestMatches, stageTimingEvidence, trustedBlank, verifiedExpiration } from './probe-flow-public.mjs';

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
const passing = (word, rawReadable = 5000, normalizedReadable = rawReadable) => ({ position: word.id, sent: true, outcome: 'pass',
  ms: { rawReadable, normalizedReadable }, arrivalMode: 'auto', stageTiming: validStages });

test('CLI interruption preserves completed and in-flight evidence with private atomic files', { timeout: 10000 }, async () => {
  const moduleUrl = new URL('./probe-flow-beta.mjs', import.meta.url).href;
  const run = `
    import { betaEvidence, handleBetaInterrupt, writeBetaEvidence } from ${JSON.stringify(moduleUrl)};
    const report = JSON.parse(process.env.FLOW_BETA_TEST_REPORT);
    report.ownerClaims = new Map([['C01', 'fixture-owner-hash'], ['C02', 'fixture-cookie']]);
    const lifecycle = handleBetaInterrupt(report, () => new Promise(() => {}), 100);
    lifecycle.signal.addEventListener('abort', () => process.stdout.write('blocked\\n'));
    writeBetaEvidence(report.output, 'checkpoint.json', betaEvidence(report));
    process.stdout.write('ready\\n');
    setInterval(() => {}, 1000);
  `;
  const interruptionCases = [
    ['SIGINT', 130, 'C02', 'open', 'default_open', 'not_attempted'],
    ['SIGTERM', 143, 'C06', 'branch', 'expiration_check', 'not_attempted'],
    ['SIGINT', 130, 'C02', 'branch', 'word_branch', 'unverified'],
    ['SIGKILL', null, 'C06', 'open', 'source_restart', 'unverified'],
  ];
  for (const [signal, status, position, operation, role, outcome] of interruptionCases) {
    const directory = await mkdtemp(join(tmpdir(), 'flow-beta-signal-test-'));
    const fixture = { output: directory, cohort, roots: {}, attempts: [{ ...passing(cohort[0]), token: 'fixture-token',
      selection: { ...cohort[0].selection, requestId: 'fixture-request' } }], activePosition: position,
    dispatches: { [position]: [{ operation, role, state: 'in_flight', at: '2026-11-29T00:00:00Z',
      owner: 'fixture-owner', chainId: 'fixture-chain', requestId: 'fixture-request' }] },
    blocked: { requestId: 'fixture-request' }, sent: { session: 2, open: 1, branch: 1 }, viewport: { width: 390, height: 844, dpr: 3 } };
    const child = spawn(process.execPath, ['--input-type=module', '--eval', run], {
      env: { ...process.env, FLOW_BETA_TEST_REPORT: JSON.stringify(fixture) }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    const ready = new Promise(resolve => child.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.includes('ready\n')) resolve();
    }));
    const exited = once(child, 'close');
    try {
      assert.equal(await Promise.race([ready.then(() => true), exited.then(() => stderr)]), true);
      assert.ok(child.kill(signal));
      assert.deepEqual(await exited, [status, status === null ? signal : null]);
      const file = status === null ? 'checkpoint.json' : 'result.json';
      const raw = await readFile(join(directory, file), 'utf8');
      const evidence = JSON.parse(raw);
      assert.equal((await stat(join(directory, file))).mode & 0o777, 0o600);
      assert.ok((await readdir(directory)).every(name => !name.endsWith('.tmp')));
      assert.doesNotMatch(raw, /fixture-(?:owner|cookie|chain|request|token)/);
      assert.equal(evidence.distinctOwners, 2);
      assert.equal(evidence.summary.gate, 'incomplete');
      assert.equal(evidence.summary.cases.length, 23);
      assert.equal(evidence.summary.cases[0].outcome, 'pass');
      assert.equal(evidence.attempts[0].ms.normalizedReadable, 5000);
      const interrupted = evidence.summary.cases.find(item => item.id === position);
      assert.equal(interrupted.outcome, outcome);
      assert.deepEqual(interrupted.dispatch[0], { operation, role, state: 'in_flight', at: '2026-11-29T00:00:00Z' });
      assert.equal(evidence.summary.cases[2].outcome, 'not_attempted');
      assert.equal(evidence.summary.core.attempted, outcome === 'unverified' ? 2 : 1);
      if (status !== null) {
        assert.equal(evidence.interruption, signal);
        assert.match(stdout, /blocked/);
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test('locks 20 distinct words across four canonical openings and P1–P3 across three poetry authorities', async () => {
  assert.equal(cohort.length, 23);
  assert.deepEqual(cohort.slice(-3).map(word => [word.id, word.word, word.selection.start, word.selection.end]),
    [['P1', '城', 6, 7], ['P2', '海內存知己', 26, 31], ['P3', '月', 0, 1]]);
  assert.equal(cohort.filter(word => word.wireOperation === 'branch').length, 0);
  assert.equal(cohort.filter(word => word.wireOperation === 'open/restartFrom').length, 23);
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
  const prior = await loadBetaCohort(release, core, poetry, fixed);
  assert.deepEqual(cohort.slice(5), prior.slice(5));
  assert.deepEqual(cohort.slice(0, 5).map(point => point.word), ['物', '本末', '终始', '先后', '近道']);
  assert.ok(cohort.every(point => point.sourceId !== 'rysxguji-daxue-1-2'));
  assert.equal(prior.filter(point => point.wireOperation === 'branch').length, 5);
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
  assert.deepEqual(betaModelCeiling, { routine: 69, maximum: 92 });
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
  report.attempts[0] = { position: 'C01', sent: true, outcome: 'relation_failure', stageTiming: { status: 'valid', ms: { ...timings, reviewToFirstQuoteMs: null } } };
  for (let i = 1; i < 5; i++) report.attempts[i] = { position: cohort[i].id, sent: true, outcome: 'relation_failure', stageTiming: validStages };
  assert.equal(summarizeBeta(report).core.outcomes.pass, 15);
  assert.equal(summarizeBeta(report).gate, 'fail');
  report.attempts[1] = passing(cohort[1]);
  assert.equal(summarizeBeta(report).gate, 'pass');
  report.attempts[2] = { position: 'C03', sent: true, outcome: 'service_error' };
  assert.equal(summarizeBeta(report).checks.noServiceErrors, false);
  report.attempts[3] = { ...passing(cohort[3]), stageTiming: { status: 'absent' } };
  assert.equal(summarizeBeta(report).gate, 'incomplete');
  assert.deepEqual(summarizeBeta(report).core.missingStageMetadata, ['C04']);
  report.attempts.pop();
  assert.equal(summarizeBeta(report).poetry.denominator, 3);
  assert.equal(summarizeBeta(report).poetry.outcomes.not_attempted, 1);
});

test('an editorial passage has its own timing and cannot pass a cold model gate', () => {
  const report = { cohort, roots: {}, attempts: cohort.map(word => passing(word)) };
  const first = report.attempts[0];
  Object.assign(first, { route: 'editorial', outcome: 'unverified', ms: { firstQuote: 75, normalizedReadable: 504 } });
  const result = summarizeBeta(report);
  assert.equal(result.gate, 'incomplete');
  assert.equal(result.core.outcomes.unverified, 1);
  assert.deepEqual(result.editorial.positions, [first.position]);
  assert.equal(result.editorial.firstQuoteMs.p50, 75);
  assert.equal(result.editorial.normalizedReadableMs.p50, 504);
});

test('preparation service failures count once and leave the point unattempted', () => {
  const report = { cohort, roots: { C01: { serviceError: true } },
    dispatches: { C01: [{ role: 'default_open' }], C06: [{ role: 'expiration_check' }] },
    attempts: [{ position: 'C01', sent: false, outcome: 'service_error' },
      { position: 'C06', sent: false, outcome: 'service_error', status: 503 }] };
  const result = summarizeBeta(report);
  assert.equal(result.core.attempted, 0);
  assert.equal(result.core.outcomes.not_attempted, 20);
  assert.equal(result.core.outcomes.service_error, 0);
  assert.equal(result.preparationServiceErrors, 2);
  assert.equal(result.serviceErrors, 2);
  assert.equal(result.checks.noServiceErrors, false);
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
    const browser = await chromium.launch({ channel: 'chromium', headless: true });
    const projection = { source: load('src/lib/flow-browser/classic-display-projector.cjs').toString(),
      data: JSON.parse(load('src/lib/flow-browser/classic-display.generated.json')) };
    try {
      for (const word of [cohort.find(word => word.id === 'C06'), cohort.find(word => word.id === 'P2')]) {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3,
          serviceWorkers: 'block' });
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
          await hitButton(page, button, true);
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

test('implicit passage IDs stay distinct when checking the production corpus', () => {
  const spec = JSON.parse(load('data/corpus-manifest.json'));
  const rows = load('data/sixclassics-sample.jsonl').toString().trim().split('\n').map(line => JSON.parse(line));
  const indexed = new Map(rows.map(row => [probePassageId(row, spec), row.text]));
  assert.equal(indexed.size, 20);
  assert.match(indexed.get('lunyu-1-2'), /君子务本/);
  assert.match(indexed.get('lunyu-1-1'), /有朋自远方来/);
  assert.equal(probePassageId({ id: 'guji' }, spec), 'guji');
  assert.throws(() => probePassageId({ ...rows[0], chapter: '未编' }, spec), /Unknown implicit/);
});
