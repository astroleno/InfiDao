import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveContentScope } from '@/lib/content/scope';
import frozen from '../docs/qa/flow-blind/2026-11-26-batch2-fixed-points.json';
import { sampleBlind } from './probe-flow-same-poem';

const points = frozen.cases.filter(entry => entry.group === 'poetry');
const fixtureModel = { endpoint: 'https://example.invalid/chat/completions', model: 'offline-fixture' };
const fixtureReader = {
  parentQuote: '月落烏啼霜滿天，江楓漁父對愁眠。',
  selectedWord: '月',
  quote: '姑蘇城外寒山寺，夜半鐘聲到客船。',
  meaning: '半夜裡，遠處的鐘聲傳到客船。',
  reflection: '鐘聲沿水面傳來，讓夜泊者的位置具體可感。',
  selectedSameWork: true,
  originRank: 1,
};

test('a rejection is recorded once, quota stops new attempts, and the packet keeps only reader-visible text', async t => {
  const parent = mkdtempSync(join(tmpdir(), 'same-poem-offline-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const output = join(parent, 'run');
  const scope = await resolveContentScope(['core']);
  const visits: string[] = [];
  const summary = await sampleBlind(points, scope, fixtureModel, output, async point => {
    visits.push(point.id);
    if (point.id === 'P1') return { reader: null, receipts: [{ phase: 'review', status: 200 }],
      charged: 3, relation: 'fail', error: 'RELATION_UNVERIFIED' };
    if (point.id === 'P3') return { reader: null, receipts: [{ phase: 'plan', status: 429 }],
      charged: 1, relation: 'unknown', error: 'MODEL_UNAVAILABLE' };
    return { reader: fixtureReader, receipts: [{ phase: 'review', status: 200 }],
      charged: 3, relation: 'pass', error: null };
  });
  assert.deepEqual(visits, ['P1', 'P2', 'P3']);
  assert.equal(summary.planned, 9);
  assert.equal(summary.delivered, 1);
  const packetPath = join(output, 'blind-packet.json');
  const packet = readFileSync(packetPath, 'utf8');
  const samples = JSON.parse(packet).samples;
  const { selectedSameWork: _same, originRank: _rank, ...visible } = fixtureReader;
  const sampleId = samples[0].id;
  assert.match(sampleId, /^[a-f0-9]{12}$/u);
  assert.deepEqual(samples, [{ id: sampleId, ...visible }]);
  assert.equal(summary.packetSha256, createHash('sha256').update(packet).digest('hex'));
  assert.equal(statSync(packetPath).mode & 0o222, 0);
  const receipts = readFileSync(join(output, 'receipts.jsonl'), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(receipts[0].maxCallsPerInvocation, 36);
  assert.equal(receipts.filter(row => row.error === 'RELATION_UNVERIFIED').length, 1);
  assert.equal(receipts.filter(row => row.status === 'started').length, 3);
  assert.equal(receipts.filter(row => row.status === 'not-attempted' && row.error === 'PROVIDER_STOP').length, 6);
  assert.equal(receipts.find(row => row.point === 'P2' && row.blindId)?.blindId, sampleId);
  await assert.rejects(sampleBlind(points, scope, fixtureModel, output), { code: 'EEXIST' });
});
