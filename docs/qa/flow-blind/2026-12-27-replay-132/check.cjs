'use strict';
// Re-score the archived releases. A literal quote under a different title
// does not satisfy the stricter test, even if the two passages are identical.
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const before = '../2026-12-27-independent-132';
const read = dir => {
  const file = name => fs.readFileSync(path.join(__dirname, dir, name));
  const bytes = gunzipSync(file('final.json.gz'));
  const sha = createHash('sha256').update(bytes).digest('hex');
  assert.equal(file('final.sha256').toString(), sha + '  final.json\n');
  return JSON.parse(bytes);
};
const a = read(before), b = read('.');
assert.equal(a.freezeSHA256, b.freezeSHA256);
assert.equal(a.questionsSHA256, b.questionsSHA256);
assert.equal(a.rows.length, 132);
assert.deepEqual(a.rows.map(x => x.id), b.rows.map(x => x.id));
function rank(row) {
  const i = row.candidates.findIndex(c =>
    c.source === row.target.source && c.text.includes(row.target.quote));
  return i < 0 ? Infinity : i + 1;
}
const samples = [a, b].map(test => test.rows.map(rank));
console.table([1, 6, 12].map(k => {
  const [x,y] = samples.map(positions => positions.map(r => r <= k));
  return { k, before: x.filter(Boolean).length, after: y.filter(Boolean).length,
    gained: y.filter((hit,i) => hit && !x[i]).length,
    lost: x.filter((hit,i) => hit && !y[i]).length };
}));
const missing = a.rows.filter(q => !q.uncompactedRank).map(q => q.id);
const stages = require('../2026-12-27-recall-stages-release.json');
assert.deepEqual(stages.rows.map(q => q.id), missing);
assert.equal(missing.length, 67);
for (const row of stages.rows) {
  const other = b.rows.find(q => q.id === row.id);
  // The original harness counts the quote alone. A matching excerpt in
  // a different title can precede the first occurrence in the right book.
  assert.equal(Boolean(row.raw), Boolean(other.uncompactedRank));
  if (row.raw) assert.ok(row.raw >= other.uncompactedRank);
  assert.equal(row.modelInput ?? Infinity, rank(other));
}
console.table(stages.summary.map(({ pack,total,raw,input6,input12 }) =>
  ({ pack,total,raw,input6,input12 })));
