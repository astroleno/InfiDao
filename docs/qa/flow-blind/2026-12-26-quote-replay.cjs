// From repository root, node --import tsx docs/qa/flow-blind/2026-12-26-quote-replay.cjs
// Reuse the exact recorded plans in both arms. No external models or private data.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { resolve } = require('node:path');
const fromRoot = file => require(resolve(file));
const { resolveContentScope } = fromRoot('src/lib/content/scope.ts');
const { candidatesFor } = fromRoot('src/lib/flow/candidates.ts');
const { applyOpenSeedQuote, resolveOpenSeedQuote } = fromRoot('src/lib/flow/open-seed-quote.ts');
const { compactCandidates } = fromRoot('src/lib/flow/context.ts');
const contains = (window, gold) => window.sourceId === gold.sourceId &&
  window.textHash === gold.textHash && window.corpusVersion === gold.corpusVersion &&
  window.start <= gold.start && window.end >= gold.end;

function cases(version) {
  const name = '2026-12-02-flow-reader-quote-' + version;
  const fixture = fromRoot('docs/qa/flow-blind/' + name + '.json');
  const receipts = JSON.parse(gunzipSync(readFileSync('docs/qa/evidence/' + name + '.json.gz'))).liveReceipts;
  return fixture.cases.map(item => {
    const snapshots = receipts.filter(r => r.pointId === item.id && r.arm === 'base' && r.snapshot);
    assert.equal(snapshots.length, 1, item.id);
    return { ...item, ...snapshots[0].planning };
  });
}

async function replay(item, useQuote) {
  const scope = await resolveContentScope(item.scope);
  assert.equal(scope.unavailable.length, 0, 'Requires all requested content packs');
  const start = performance.now();
  const rows = await candidatesFor(item.terms, item.focus, new Set(), undefined, [], scope.packIds);
  const pool = performance.now();
  const resolution = useQuote ? await resolveOpenSeedQuote(item.seed, scope) : undefined;
  const { recalled, quoteRange } = applyOpenSeedQuote(rows, resolution, new Set(), []);
  const quote = performance.now();
  const compact = compactCandidates(recalled, item.terms, undefined, [], undefined, quoteRange);
  const windows = compact.windows;
  const end = performance.now();
  assert.ok(recalled.length <= 40 && windows.length <= 12);
  const target = item.gold[0][0];
  const rank = windows.findIndex(window => contains(window, target));
  if (rank >= 0) {
    const row = compact.passages[rank];
    const window = windows[rank];
    assert.equal(compact.input[rank].text, row.text.slice(window.start, window.end));
    assert.equal(row.text.slice(target.start, target.end), target.quote);
  }
  return { id: item.id, rank: rank < 0 ? null : rank + 1, hit: Boolean(quoteRange),
    ms: end - start, pool: pool - start, verify: quote - pool, compact: end - quote };
}

const quantile = (data, q) => +[...data].sort((a,b) => a - b)[Math.ceil(data.length*q) - 1].toFixed(2);
async function main() {
  const samples = ['v5', 'v5b'].flatMap(cases);
  assert.equal(samples.length, 20);
  const runs = { ordinary: [], quotation: [] };
  // As in the service, the first planning stage prepares the lexical index.
  await candidatesFor(['知止', '有定'], '', new Set());
  for (let i = 0; i < 5; i++) {
    for (const [j, sample] of samples.entries()) {
      for (const enabled of (i + j) % 2 ? [true, false] : [false, true]) {
        const result = await replay(sample, enabled);
        runs[enabled ? 'quotation' : 'ordinary'].push(result);
      }
    }
  }
  for (const [name, records] of Object.entries(runs)) {
    const first = records.slice(0, samples.length);
    for (const [index, row] of records.entries()) {
      assert.equal(row.rank, first[index % samples.length].rank, row.id);
    }
    console.log(name, first.map(r => r.id + '=' + (r.rank ?? '—')).join(' '));
    for (const group of ['C', 'P', 'all']) {
      const include = row => group === 'all' || row.id.includes('-' + group);
      const rows = records.filter(include);
      const times = key => rows.map(row => row[key]);
      console.log(name, group, JSON.stringify({ total: first.filter(include).length,
        top1: first.filter(row => include(row) && row.rank === 1).length,
        top12: first.filter(row => include(row) && row.rank).length,
        unique: first.filter(row => include(row) && row.hit).length,
        p50: quantile(times('ms'), .5), p95: quantile(times('ms'), .95),
        pool: quantile(times('pool'), .5), verify: quantile(times('verify'), .5),
        compact: quantile(times('compact'), .5) }));
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
