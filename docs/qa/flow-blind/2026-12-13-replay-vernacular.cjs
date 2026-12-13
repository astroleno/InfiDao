// Run with node --import tsx from the repository root. No live model requests.
const assert = require('node:assert/strict');
const { evaluateFlowRecall } = require('../../../scripts/run-flow-recall.ts');
const runs = require('./2026-12-13-vernacular-results.json');

async function replay() {
  for (const [name, run] of Object.entries(runs)) {
    const { cases } = require('./' + run.fixture);
    assert.deepEqual(run.plans.map(plan => plan.id), cases.map(item => item.id));
    const input = cases.map((item, index) => {
      const { terms, focus } = run.plans[index];
      return { ...item, terms, focus };
    });
    const report = await evaluateFlowRecall({ cases: input }, true);
    const results = report.cases.map(item => {
      const [target] = item.evidence[0].alternatives;
      return { id: item.id, pool: target.sameSourceAt40, rank: target.top12, status: item.groups[0].ordinary };
    });
    assert.deepEqual(results, run.results, name);
    for (const group of ['C', 'P']) {
      const rows = results.filter(item => item.id.startsWith(group));
      const hits = k => rows.filter(item => item.rank && item.rank <= k).length;
      console.log(name, group, { total: rows.length, top1: hits(1), top3: hits(3), top12: hits(12),
        source40: rows.filter(item => item.pool).length });
    }
  }
}
replay().catch(error => { console.error(error); process.exitCode = 1; });
