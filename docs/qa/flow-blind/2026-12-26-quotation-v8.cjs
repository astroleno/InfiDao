// Run from a checkout root with Node 22+ and --import tsx. The default
// mode only verifies the saved results. --live runs ONE paid reader session.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const { execFileSync } = require('node:child_process');
const { cases } = require('./2026-12-26-quotation-v8.json');
const flow = file => require(resolve('src/lib/flow', file + '.ts'));
const { candidatesFor, findFlowPassage } = flow('candidates');
const { runFlow } = flow('service');
const { withFlowTimings, recordFlowStreamEmission, flowStageTimings } = flow('timings');
const { withFlowModelBudget } = flow('model-budget');
const { flowModelConfig } = flow('model');

function contains(range, gold) {
  return !!range && range.sourceId === gold.sourceId && range.textHash === gold.textHash &&
    range.corpusVersion === gold.corpusVersion && range.start <= gold.start && range.end >= gold.end;
}
function delivered(frame) {
  const { sourceId, textHash, corpusVersion, quoteStart: start, quoteEnd: end, quote, source, chapterLabel } = frame;
  return { sourceId, textHash, corpusVersion, start, end, quote, source, chapterLabel };
}
async function verify(range) {
  const row = await findFlowPassage(range.sourceId, range.corpusVersion);
  assert.ok(row);
  assert.equal(row.corpusVersion, range.corpusVersion);
  assert.equal(createHash('sha256').update(row.text).digest('hex'), range.textHash);
  assert.equal(row.text.slice(range.start, range.end), range.quote);
  if (range.source) assert.equal(range.source, row.source);
  if (range.chapterLabel) assert.equal(range.chapterLabel, row.chapter);
}
async function live(item, arm) {
  assert.ok(item && ['before', 'after'].includes(arm));
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const model = flowModelConfig().model;
  await candidatesFor(['知止', '有定'], '', new Set(), undefined, [], item.scope);
  const record = { id: item.id, arm, revision, model, calls: 0 };
  const budget = {
    reserveModels: async n => { assert.ok(record.calls + n <= 3); },
    chargeModel: async () => { assert.ok(++record.calls <= 3); },
  };
  const request = { graph: true, op: 'open', seed: item.seed, contentPacks: item.scope, requestId: randomUUID() };
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  await withFlowTimings('open', async () => {
    try {
      await withFlowModelBudget(budget, () => runFlow(request, randomUUID(), AbortSignal.timeout(60000), event => {
        recordFlowStreamEmission(event);
        const frame = event.chain?.frames[0];
        if (frame && !record.head) {
          record.firstMs = elapsed();
          record.head = delivered(frame);
        }
        if (event.type === 'done' && frame?.ready) {
          record.done = delivered(frame);
          record.reflection = frame.reflection;
          record.connection = frame.knowledge?.relation?.description;
        }
      }, undefined, snapshot => {
        const rank = windows => windows.findIndex(window => contains(window, item.gold[0][0])) + 1 || null;
        record.pool = rank(snapshot.recalled);
        record.rank = rank(snapshot.compact);
        record.terms = snapshot.terms;
        record.focus = snapshot.focus;
        record.windows = snapshot.compact;
      }));
    } catch (err) {
      record.error = err.code || err.name;
    }
    record.totalMs = elapsed();
    record.stages = flowStageTimings();
  }, true);
  console.log(JSON.stringify(record));
}

async function check() {
  const results = require('./2026-12-26-quotation-v8-results.json');
  assert.equal(results.length, 2 * cases.length);
  for (const arm of ['before', 'after']) {
    const rows = results.filter(row => row.arm === arm);
    for (const item of cases) {
      const match = rows.filter(row => row.id === item.id);
      assert.equal(match.length, 1);
      const row = match[0];
      const gold = item.gold[0][0];
      await verify(gold);
      for (const value of [row.head, row.done]) if (value) {
        await verify(value);
        assert.ok(row.windows.some(window => contains(window, value)));
      }
      assert.equal(row.rank, row.windows?.findIndex(window => contains(window, gold)) + 1 || null);
      row.exact = contains(row.done, gold);
      console.log(arm, row.id, row.rank, row.exact, row.error || '', row.done?.quote);
    }
    const median = field => {
      const times = rows.map(row => row[field]).filter(Number.isFinite).sort((a,b) => a-b);
      return (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2;
    };
    console.log(arm, { top12: rows.filter(r => r.rank).length, first: rows.filter(r => r.rank === 1).length,
      delivered: rows.filter(r => r.exact).length, firstMs: median('firstMs'), totalMs: median('totalMs') });
  }
}

(process.argv[2] === '--live' ? live(cases.find(item => item.id === process.argv[3]), process.argv[4]) : check())
  .catch(err => { console.error(err.name, err.code || 'assertion failed'); process.exitCode = 1; });
