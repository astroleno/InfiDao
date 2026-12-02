import { spawnSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { checkedFrame, checkWindows, scopedPassages, windowsAtEmission } from './evidence.mts';
import { freezeSchedule, runLimit, sanitizePlan, sha } from './pair-format.mjs';

const program = fileURLToPath(new URL('paired.mjs', import.meta.url));
const sample = JSON.parse(readFileSync(new URL('fixture.json', import.meta.url)));
const readyRows = rows => rows.filter(row => row.type === 'result' && row.status === 'ok');
const open = (id, seed) => ({ id, request: { op: 'open', seed, contentPacks: ['core'] } });
const checkouts = [process.env.FLOW_BENCH_TEST_BASE, process.env.FLOW_BENCH_TEST_CANDIDATE];
const checkoutTest = { timeout: 45000, skip: checkouts.every(Boolean) ? false :
  'Set FLOW_BENCH_TEST_BASE and FLOW_BENCH_TEST_CANDIDATE to run against two checkouts' };

function runMock(points) {
  const work = mkdtempSync(join(tmpdir(), 'infidao-paired-test-'));
  try {
    const input = join(work, 'points.json'), output = join(work, 'output');
    writeFileSync(input, JSON.stringify(points), { mode: 0o600 });
    const run = spawnSync(process.execPath, [program, '--mock', '--points', input, '--output', output,
      '--base', checkouts[0], '--candidate', checkouts[1]],
      { encoding: 'utf8', timeout: 40000, env: { ...process.env, FLOW_API_KEY: 'private-fixture-real-env-sentinel' } });
    if (run.error) throw run.error;
    const file = join(output, 'evidence.jsonl');
    const raw = readFileSync(file, 'utf8');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(output).mode & 0o777, 0o700);
    assert.doesNotMatch(raw, /private-fixture-|privateFixtureMetadata|requestId|chainId|authorization|headers|systemPrompt/u);
    return { status: run.status, rows: raw.trim().split('\n').map(line => JSON.parse(line)) };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

test('frozen per-stratum schedule and unique allowlisted requests', () => {
  const points = freezeSchedule({ cases: sample }, 'mock');
  assert.equal(runLimit, 128);
  assert.throws(() => freezeSchedule(sample, 'live'), /INVALID_POINT_COUNT/);
  const balanced = [['core'], ['core', 'poetry']].flatMap((contentPacks, scopeIndex) =>
    ['open', 'click'].flatMap(layer => Array.from({ length: 4 }, (_, index) => ({
      id: layer + '-' + scopeIndex + '-' + index,
      request: { ...(layer === 'click' ? sample[2].request : {}), op: 'open', contentPacks, seed: 'seed ' + index },
    }))));
  const live = freezeSchedule(balanced, 'live');
  assert.throws(() => freezeSchedule(Array.from({ length: 16 }, (_, index) =>
    open('point-' + index, 'distinct ' + index)), 'live'), /INVALID_LIVE_STRATA/);
  assert.throws(() => freezeSchedule(balanced.map((point, index) => index === 0 ?
    { ...point, request: { ...point.request, contentPacks: ['core', 'poetry'], seed: 'other' } } : point), 'live'),
  /INVALID_LIVE_STRATA/);
  assert.equal(live.flatMap(point => point.order).length * 4, runLimit);
  assert.deepEqual(live.map(point => point.order[0]), Array.from({ length: 8 }, () => ['base', 'candidate']).flat());
  assert.throws(() => freezeSchedule([sample[0], { ...sample[0], id: 'repeat' }], 'mock'), /DUPLICATE_POINT_REQUEST/);
  assert.throws(() => freezeSchedule([{ ...sample[0], request: { ...sample[0].request, gold: { text: 'private' } } }], 'mock'), /INVALID_POINT_REQUEST/);
  assert.deepEqual(points.map(({ layer, order }) => [layer, order]), [
    ['open', ['base', 'candidate']], ['open', ['candidate', 'base']],
    ['click', ['base', 'candidate']], ['open', ['base', 'candidate']],
  ]);
});

const coreScope = { packIds: ['core'], versions: { core: 'core-v1' }, fingerprint: 'core', unavailable: [] };
const mixedScope = { ...coreScope, packIds: ['core', 'poetry'], versions: { ...coreScope.versions, poetry: 'poetry-pack-v1' }, fingerprint: 'mixed' };
const corePassage = { id: 'core-source', corpusVersion: 'core-v1', text: '甲乙丙丁戊己庚辛。' };
const poemPassage = { id: 'poetry-source', corpusVersion: 'poetry:revision1', text: '春山秋水。', work: { packId: 'poetry' } };
for (const row of [corePassage, poemPassage]) row.textHash = sha(row.text);
const rangeFor = (row, start, end) => ({ sourceId: row.id, corpusVersion: row.corpusVersion, textHash: row.textHash, start, end });
const frameFor = (row, start, end) => {
  const { sourceId, corpusVersion, textHash } = rangeFor(row, start, end);
  return { sourceId, corpusVersion, textHash, ready: true, fullText: row.text, quote: row.text.slice(start, end),
    quoteStart: start, quoteEnd: end, meaning: 'fixture', reflection: 'fixture' };
};
const observe = (scope, ...ranges) => ({ scope, recalled: ranges, compact: ranges });
const findCore = async id => id === corePassage.id ? corePassage : undefined;

test('window authority rejects unenabled poetry, inactive revisions, modified text, and a mismatched observed scope', async () => {
  const findActivePoetry = async (id, version) => {
    assert.equal(version, mixedScope.versions.poetry);
    return id === poemPassage.id ? poemPassage : undefined;
  };
  const coreRead = scopedPassages(coreScope, findCore, findActivePoetry);
  const mixedRead = scopedPassages(mixedScope, findCore, findActivePoetry);
  const poem = rangeFor(poemPassage, 0, 4);
  assert.equal(await coreRead(poem), undefined);
  assert.equal((await checkedFrame(frameFor(poemPassage, 0, 4), [poem], coreRead)).verified, false);
  assert.equal(await coreRead({ ...rangeFor(corePassage, 0, 4), corpusVersion: 'core-stale' }), undefined);
  await assert.rejects(checkWindows(coreScope, observe(mixedScope, poem), [], coreRead), { code: 'RETRIEVAL_SCOPE_MISMATCH' });
  await assert.rejects(checkWindows(coreScope, observe(coreScope, poem), [], coreRead), { code: 'RETRIEVAL_SOURCE_IDENTITY_MISMATCH' });
  await assert.rejects(checkWindows(mixedScope, observe(mixedScope, { ...poem, corpusVersion: 'poetry:stale' }), [], mixedRead),
    { code: 'RETRIEVAL_SOURCE_IDENTITY_MISMATCH' });
  const modified = { ...poemPassage, text: '春山冬水。' };
  const wrongRaw = scopedPassages(mixedScope, findCore, async () => modified);
  await assert.rejects(checkWindows(mixedScope, observe(mixedScope, poem), [], wrongRaw), { code: 'RETRIEVAL_SOURCE_IDENTITY_MISMATCH' });
  const audit = await checkWindows(mixedScope, observe(mixedScope, poem), [[{ sourceId: poem.sourceId, text: '春山秋水', excerptStart: 0 }]], mixedRead);
  assert.equal(audit.generationInputs[0].matchesCompact, true);
  assert.equal((await checkedFrame(frameFor(modified, 0, 4), [poem], mixedRead)).verified, false);
});

test('first and terminal quotations both require a matching generation window at emission', async () => {
  const read = scopedPassages(coreScope, findCore, async () => undefined);
  const observation = observe(coreScope, rangeFor(corePassage, 2, 6));
  const input = [[{ sourceId: corePassage.id, text: '丙丁戊己' }]];
  const audit = await checkWindows(coreScope, observation, input, read);
  const at = count => windowsAtEmission(observation, audit, count);
  const good = frameFor(corePassage, 2, 4), badFirst = frameFor(corePassage, 0, 2), badDone = frameFor(corePassage, 6, 8);
  assert.equal((await checkedFrame(good, at(1), read)).verified, true);
  assert.equal((await checkedFrame(badFirst, at(1), read)).verified, false);
  assert.equal((await checkedFrame(badDone, at(1), read)).verified, false);
  assert.equal((await checkedFrame(good, at(0), read)).verified, false);
  const noPost = await checkWindows(coreScope, observation, [], read);
  const mismatched = await checkWindows(coreScope, observation, [[{ ...input[0][0], text: corePassage.text }]], read);
  for (const windows of [windowsAtEmission(undefined, null, 1), windowsAtEmission(observation, noPost, 1),
    windowsAtEmission(observation, mismatched, 1)]) assert.equal((await checkedFrame(good, windows, read)).verified, false);
});

const validCue = { pack: 'core', kind: 'quote', text: '物有本末' };
const planShape = (cues, clean = text => text) => sanitizePlan({ cues }, clean);

test('planner cue capture distinguishes absence, empty arrays, valid structure, and masked valid input', () => {
  assert.equal(sanitizePlan({ terms: ['礼义'] }, text => text).cueShape.status, 'absent');
  assert.deepEqual(planShape([]).cueShape, { status: 'valid', type: 'array', arrayLength: 0, items: [], replayable: true });
  const valid = planShape([validCue, { ...validCue, text: '' }]);
  assert.equal(valid.cueShape.status, 'valid');
  assert.ok(valid.cueShape.replayable);
  assert.deepEqual(valid.cues, [validCue, { ...validCue, text: '' }]);
  assert.deepEqual(planShape([validCue], () => '[REDACTED]').cueShape, { ...planShape([validCue]).cueShape, replayable: false });
});

test('extra cue keys keep the raw list invalid without disclosing key names or values', () => {
  const other = { ...validCue, text: '克己复礼' };
  const capture = planShape([validCue, { ...other, privateKeyName: 'privateKeyValue' }]);
  assert.equal(capture.cueShape.status, 'invalid');
  assert.equal(capture.cueShape.arrayLength, 2);
  assert.equal(capture.cueShape.replayable, false);
  assert.ok(capture.cueShape.items[0].valid);
  assert.deepEqual(capture.cueShape.items[1], {
    type: 'object', valid: false, allowedFieldsComplete: true,
    fields: { pack: 'valid', kind: 'valid', text: 'valid' }, unknownKeyCount: 1,
  });
  assert.deepEqual(capture.cues, [validCue, other]);
  assert.doesNotMatch(JSON.stringify(capture), /privateKey/u);
});

test('one invalid item or a list longer than two rejects the full raw cue array', () => {
  const capture = planShape([validCue, { pack: 'private-unknown-enum', kind: false }]);
  assert.equal(capture.cueShape.status, 'invalid');
  assert.equal(capture.cueShape.arrayLength, 2);
  assert.deepEqual(capture.cues, [validCue]);
  assert.equal(capture.cueShape.items[1].allowedFieldsComplete, false);
  assert.deepEqual(capture.cueShape.items[1].fields, { pack: 'invalid_enum', kind: 'wrong_type', text: 'missing' });
  assert.doesNotMatch(JSON.stringify(capture), /private-unknown-enum/u);
  assert.equal(planShape([validCue, 3]).cueShape.items[1].type, 'number');

  const three = planShape([validCue, validCue, validCue]);
  assert.equal(three.cueShape.status, 'invalid');
  assert.equal(three.cueShape.arrayLength, 3);
  assert.ok(three.cueShape.items.every(item => item.valid));
  assert.equal(planShape(null).cueShape.status, 'invalid');
  assert.equal(planShape(null).cueShape.arrayLength, null);
  assert.equal(planShape([{ ...validCue, text: '字'.repeat(65) }]).cueShape.items[0].fields.text, 'too_long');
});

test('two actual checkouts replay seeded open and checked source restart with SSE, windows, repair, and error rows', checkoutTest, () => {
  const invalidSource = structuredClone(sample[2]);
  invalidSource.id = 'mock-invalid-source';
  invalidSource.request.restartFrom.textHash = invalidSource.request.selection.textHash = '0'.repeat(64);
  const unknownCue = open('mock-unknown-cue-key', '模拟带未许可字段的检索线索');
  const { status, rows } = runMock([...sample, invalidSource, unknownCue]);
  assert.equal(status, 0);
  assert.equal(rows[0].scheduled.length, 12);
  assert.equal(rows[0].mode, 'mock');
  const preflight = rows.find(row => row.type === 'preflight');
  assert.equal(preflight.base.runtime.checkout, realpathSync(checkouts[0]));
  assert.equal(preflight.candidate.runtime.checkout, realpathSync(checkouts[1]));
  assert.equal(preflight.base.runtime.corpusSha256, preflight.candidate.runtime.corpusSha256);
  assert.equal(rows.find(row => row.type === 'postflight').verified.every(row => row.unchanged), true);
  assert.equal(readyRows(rows).length, 8);
  for (const row of readyRows(rows)) {
    assert.equal(row.delivery.ready && row.delivery.verified && row.firstQuoteVerified, true);
    assert.equal(row.snapshot.recalled.length, 40);
    assert.equal(row.snapshot.compact.length, 12);
    assert.equal(row.windowAudit.checkedRanges, 52);
    assert.ok(row.windowAudit.generationInputs.every(entry => entry.matchesCompact && entry.count === 12));
    assert.ok(row.events.some(event => event.hasQuote));
    assert.equal(row.events.at(-1).type, 'done');
    assert.equal(row.calls.charged, row.calls.sent);
    assert.ok(row.calls.sent <= 4);
    assert.equal(row.calls.repair, row.pointId === 'mock-repair' ? 1 : 0);
    assert.equal(row.planning.capture, 'ok');
    assert.equal(row.planning.cues[0].pack, 'core');
    assert.equal(row.planning.cueShape.status, row.pointId === unknownCue.id ? 'invalid' : 'valid');
    assert.ok(row.timings.firstEventMs <= row.timings.firstQuoteMs && row.timings.firstQuoteMs <= row.timings.totalMs);
    assert.ok(Number.isFinite(row.timings.reviewToFirstQuoteMs));
    if (row.layer === 'click') {
      assert.equal(row.sourceCheck.sourceIdentity.selectedWord, '止');
      assert.ok(row.snapshot.compact.some(window => window.sourceId.startsWith('poetry-')));
    }
  }
  assert.ok(readyRows(rows).filter(row => row.arm === 'base').every(row => row.snapshot.verifiedCues === null));
  assert.ok(readyRows(rows).filter(row => row.arm === 'candidate').some(row =>
    row.snapshot.verifiedCues?.some(match => match.sourceId === 'rysxguji-daxue-1-3')));
  const invalidCandidate = rows.find(row => row.type === 'result' && row.pointId === unknownCue.id && row.arm === 'candidate');
  assert.equal(invalidCandidate.planning.cueShape.items[1].unknownKeyCount, 1);
  assert.equal(invalidCandidate.planning.cues.length, 2);
  assert.equal(invalidCandidate.snapshot.verifiedCues, null);
  const errors = rows.filter(row => row.type === 'result' && row.status === 'error');
  assert.equal(errors.length, 4);
  assert.ok(errors.filter(row => row.pointId === 'mock-plan-error').every(row => row.error.code === 'MODEL_INVALID' && row.calls.sent === 1));
  assert.ok(errors.filter(row => row.pointId === 'mock-invalid-source').every(row => row.error.code === 'POINT_SOURCE_IDENTITY_MISMATCH' && row.calls === null));
  assert.equal(rows.at(-1).knownProviderRequests, 0);
  assert.equal(rows.at(-1).upperBoundProviderRequests, 0);
});

test('provider quota stops the current arm and preserves pending rows without retry', checkoutTest, () => {
  const { status, rows } = runMock([open('mock-provider-stop', '模拟配额'), sample[0]]);
  assert.equal(status, 1);
  const results = rows.filter(row => row.type === 'result');
  assert.equal(results.length, 4);
  assert.equal(results[0].status, 'error');
  assert.equal(results[0].calls.sent, 1);
  assert.equal(results[0].calls.receipts[0].httpStatus, 429);
  assert.ok(results.slice(1).every(row => row.status === 'not_attempted'));
  assert.equal(rows.at(-1).stop, 'PROVIDER_STOP');
  assert.equal(rows.at(-1).upperBoundProviderRequests, 0);
});
