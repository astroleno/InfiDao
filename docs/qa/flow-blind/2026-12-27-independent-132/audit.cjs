'use strict';
// Audit the archived replay without running a ranker or modifying the seal.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { sha, corpus } = require('./corpus.cjs');
const { getJSON, digest, local, validation } = require('./validate.cjs');
const { aggregate, comparison } = require('./metrics.cjs');
const read = name => readFileSync(local(name), 'utf8');
const seal = getJSON('freeze.json');
const stamp = digest('freeze.json');
assert.equal(read('SHA256SUMS'), stamp + '  freeze.json\n');
for (const [path, value] of Object.entries(seal.frozenFiles)) assert.equal(digest(path), value);
const { questions, references, files } = validation();
assert.deepEqual(files, seal.corpus.files);
assert.deepEqual(references, getJSON('references.json'));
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
  const bytes = gunzipSync(readFileSync(local(label + '.json.gz')));
  assert.equal(read(label + '.sha256'), sha(bytes) + '  ' + label + '.json\n');
  const data = JSON.parse(bytes);
  assert.equal(data.phase, label);
  assert.equal(data.freezeSHA256, stamp);
  assert.equal(data.questionsSHA256, seal.frozenFiles['questions.json']);
  assert.equal(data.rows.length, questions.length);
  data.rows.forEach((row, i) => {
    const query = questions[i];
    assert.equal(row.id, query.id);
    assert.deepEqual(row.target, query.target);
    assert.deepEqual(row.terms, query.terms);
    assert.equal(row.focus, query.focus);
    assert.ok(row.candidates.length <= 12);
    for (const c of row.candidates) {
      assert.ok(query.packs.includes(c.pack));
      const evidence = texts.get(JSON.stringify([c.source, c.chapter])) ?? [];
      assert.ok(c.text.length && evidence.some(full => full.includes(c.text)), 'Unknown excerpt: ' + row.id);
    }
    const rank = row.candidates.findIndex(c => c.text.includes(row.target.quote));
    assert.equal(row.targetRank, rank < 0 ? null : rank + 1);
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
