'use strict';
// Audit the archived replay without running a ranker or modifying the seal.
const assert = require('node:assert/strict');
const {checkSeal,checkDeck}=require('./check.cjs');
const { readReport } = require('./report.cjs');
const { corpus } = require('./corpus.cjs');
const { aggregate, comparison } = require('./metrics.cjs');
const {lock:seal,stamp}=checkSeal();
const {questions,references}=checkDeck(seal);
const { core, poetry } = corpus();
// Use title plus chapter and full text. Not all packs expose the same
// identifier in the SQLite table and in the public passage API.
const texts = new Map();
for (const row of [...core, ...poetry]) {
  const key = JSON.stringify([row.source, row.chapter]);
  const entries = texts.get(key) ?? [];
  entries.push(row.text);
  texts.set(key, entries);
}
function report(label) {
  const data = readReport(label);
  assert.equal(data.phase, label);
  assert.equal(data.freezeSHA256, stamp);
  assert.equal(data.questionsSHA256, seal.frozenFiles['questions.json']);
  assert.equal(data.rows.length, questions.length);
  data.rows.forEach((row, i) => {
    const query = questions[i];
    assert.equal(row.id, query.id);
    assert.deepEqual(row.target, query.target);
    assert.deepEqual(row.foil, query.foil);
    assert.equal(row.scope, query.packs.join('+'));
    assert.equal(row.theme, query.group);
    assert.equal(row.targetPack, references[query.target.quote][0].pack);
    assert.equal(row.kind, query.kind);
    assert.equal(row.pair, query.id.slice(0,-1));
    assert.ok(Number.isInteger(row.poolSize) && row.poolSize>=0);
    assert.ok(row.uncompactedRank===null || (Number.isInteger(row.uncompactedRank) && row.uncompactedRank>=1 && row.uncompactedRank<=row.poolSize));
    assert.deepEqual(row.terms, query.terms);
    assert.equal(row.focus, query.focus);
    assert.ok(row.candidates.length <= 12);
    for (const [j,c] of row.candidates.entries()) {
      assert.equal(c.rank,j+1);
      assert.ok(query.packs.includes(c.pack));
      const evidence = texts.get(JSON.stringify([c.source, c.chapter])) ?? [];
      assert.ok(c.text.length && evidence.some(full => full.includes(c.text)), 'Unknown excerpt: ' + row.id);
    }
    const rank = row.candidates.findIndex(c => c.text.includes(row.target.quote));
    assert.equal(row.targetRank, rank < 0 ? null : rank + 1);
    const strictRank = t => {
      const [loc] = references[t.quote];
      const i = row.candidates.findIndex(c=>c.pack===loc.pack && c.chapter===loc.chapter && c.source===t.source && c.text.includes(t.quote));
      return i<0 ? null : i+1;
    };
    assert.equal(row.targetRank,strictRank(query.target));
    if(query.foil) assert.equal(row.foilRank,strictRank(query.foil));
    for(const k of [1,6,12]){
      const t = (row.targetRank ?? Infinity) <= k;
      const f = (row.foilRank ?? Infinity) <= k;
      assert.equal(row.hits['top'+k],t);
      if(query.foil) {
        const outcome = t ? (!f ? 'targetOnly' : row.targetRank < row.foilRank ? 'targetAhead' : row.targetRank === row.foilRank ? 'sameRank' : 'foilAhead') : f ? 'foilOnly' : 'neither';
        assert.equal(row.contrast['top'+k],outcome);
      }
    }
  });
  assert.deepEqual(aggregate(data.rows), data.summary);
  return data;
}
const old = report('baseline'), current = report('final');
assert.deepEqual(comparison(old.rows, current.rows), current.vsBaseline);
const scores = [];
for (const checkTitle of [false, true]) {
  for (const limit of [1, 6, 12]) {
    const measure = rows => new Set(rows.filter(r => r.candidates.slice(0, limit).some(c =>
      (!checkTitle || c.source === r.target.source) && c.text.includes(r.target.quote))).map(r => r.id));
    const before = measure(old.rows), after = measure(current.rows);
    scores.push({ match: checkTitle ? 'quote + source' : 'quote', limit, total: questions.length,
      before: before.size, after: after.size,
      gained: [...after].filter(id => !before.has(id)).length,
      lost: [...before].filter(id => !after.has(id)).length });
  }
}
console.table(scores);

// Classify misses using the frozen quote-only rule. The raw report stores
// rank and pool size, so the stricter title check applies only after clipping.
const stage = row => {
  if (row.targetRank != null) return row.targetRank <= 6 ? 'top6' : 'rank7to12';
  if (row.uncompactedRank != null) return 'lostInExcerpt';
  return row.poolSize === 0 ? 'empty' : 'otherPassages';
};
const breakdown = [];
for (const data of [old, current]) {
  for (const pack of ['core', 'poetry']) {
    const counts = { empty: 0, otherPassages: 0, lostInExcerpt: 0, rank7to12: 0, top6: 0 };
    for (const row of data.rows.filter(r => r.targetPack === pack)) counts[stage(row)]++;
    breakdown.push({ revision: data.phase, pack, ...counts });
  }
}
console.table(breakdown);
const displaced = old.rows.flatMap((before, i) => {
  const after = current.rows[i];
  if (before.targetRank !== 1 || after.targetRank === 1) return [];
  return [{ id: after.id, source: after.target.source, quote: after.target.quote,
    rank: after.targetRank, nowFirst: after.candidates[0]?.source }];
});
if (displaced.length) console.table(displaced);
