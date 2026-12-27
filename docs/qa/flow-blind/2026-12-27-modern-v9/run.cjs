'use strict';
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const sha = src => createHash('sha256').update(src).digest('hex');
const root = process.cwd();
const file = readFileSync(join(__dirname, 'blind.v1.json'));
const fingerprint = sha(file);
assert.equal(fingerprint, '6c0da5e89ee0afcdb67c911cbfa4c8f30f1e6468ed1ecebf7532331eb31037a1');
const { checks, targets, referenceCore, referencePoetry } = JSON.parse(file);
const { flowCorpus, candidatesFor } = require(join(root, 'src/lib/flow/candidates.ts'));
const { compactCandidates } = require(join(root, 'src/lib/flow/context.ts'));
const { activePoetryPassage, activePoetryManifest, resetContentStore } = require(
  join(root, 'src/lib/content/store.ts'),
);
const filename = tag => {
  assert(/^[a-zA-Z\d_-]+$/.test(tag));
  return join(__dirname, 'result-' + tag + '.json');
};
const [save, compare] = process.argv.slice(2);
const rank = (list, key) => {
  const { accepted, quote } = targets[key];
  const at = list.findIndex(r => accepted.some(x => x.id === (r.sourceId ?? r.id)) && r.text.includes(quote));
  return at < 0 ? null : at + 1;
};
const isHit = (position, n) => position !== null && position <= n;
const fields = {
  pool: r => isHit(r.raw, 40),
  raw6: r => isHit(r.raw, 6),
  raw12: r => isHit(r.raw, 12),
  input1: r => isHit(r.used, 1),
  input6: r => isHit(r.used, 6),
  input12: r => isHit(r.used, 12),
};
function summarize(list) {
  const sum = f => list.filter(f).length;
  return {
    n: list.length,
    ...Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, sum(f)])),
    mrr12: +(list.reduce((a, r) => a + (r.used ? 1 / r.used : 0), 0) / list.length).toFixed(4),
  };
}
function report(results) {
  const selected = (type, scope = null) =>
    results.filter(r => r.type === type && (!scope || r.scope === scope));
  const groups = {
    primary: selected('primary'),
    core: selected('primary', 'core'),
    mixed: selected('primary', 'mixed'),
    paraphrase: selected('paraphrase'),
    contrast: selected('contrast'),
    literal: selected('literal'),
  };
  const summary = Object.fromEntries(Object.entries(groups).map(([k, l]) => [k, summarize(l)]));
  const pairs = groups.paraphrase.map(r => [r, groups.primary.find(p => p.key === r.key)]);
  const pairMetric = n => ({
    both: pairs.filter(([a, b]) => isHit(a.used, n) && isHit(b.used, n)).length,
    onlyOne: pairs.filter(([a, b]) => isHit(a.used, n) !== isHit(b.used, n)).length,
    neither: pairs.filter(([a, b]) => !isHit(a.used, n) && !isHit(b.used, n)).length,
  });
  const trapMetric = n => ({
    targetAhead: groups.contrast.filter(r => isHit(r.used, n) && (!r.decoy || r.used < r.decoy)).length,
    decoyAhead: groups.contrast.filter(r => isHit(r.decoy, n) && (!r.used || r.decoy < r.used)).length,
    neither: groups.contrast.filter(r => !isHit(r.used, n) && !isHit(r.decoy, n)).length,
  });
  const checks = {
    pair6: pairMetric(6),
    pair12: pairMetric(12),
    contrast6: trapMetric(6),
    contrast12: trapMetric(12),
  };
  return { summary, checks };
}
async function run() {
  const corpus = await flowCorpus();
  assert.equal(corpus.length, referenceCore);
  const active = await activePoetryManifest();
  assert.equal(active.version, referencePoetry);
  const byId = new Map(corpus.map(r => [r.id, r]));
  for (const [key, t] of Object.entries(targets)) {
    for (const { id, hash, offset } of t.accepted) {
      const row = t.scope === 'mixed' ? await activePoetryPassage(id, active.version) : byId.get(id);
      assert(
        row && sha(row.text) === hash && row.text.slice(offset, offset + t.quote.length) === t.quote,
        'Reference mismatch ' + key,
      );
    }
  }
  console.log(JSON.stringify({ fingerprint, validated: Object.keys(targets).length, cases: checks.length }));
  const results = [];
  for (const q of checks) {
    const { id, key, type, negative, focus } = q;
    const scope = targets[key].scope;
    const terms = [...q.terms];
    const rows = await candidatesFor(
      terms,
      focus,
      new Set(),
      undefined,
      [],
      scope === 'mixed' ? ['core', 'poetry'] : ['core'],
    );
    assert(rows.length <= 40);
    const raw = rank(rows, key);
    const { input, windows } = compactCandidates(rows, terms);
    assert(input.length <= 12 && windows.length === input.length, id);
    for (const [i, item] of input.entries()) {
      const r = rows.find(x => x.id === item.sourceId),
        w = windows[i];
      assert(
        r && r.id === w.sourceId && item.text === r.text.slice(w.start, w.end),
        id + ' invalid source excerpt',
      );
    }
    assert.deepEqual(terms, q.terms);
    results.push({
      id,
      key,
      type,
      scope,
      raw,
      used: rank(input, key),
      ...(negative ? { decoy: rank(input, negative) } : {}),
    });
  }
  const rev = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const info = report(results);
  const data = { fingerprint, rev, runtime: process.version, ...info, results };
  if (save) writeFileSync(filename(save), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  console.table(info.summary);
  console.log(JSON.stringify(info.checks));
  if (compare) {
    const base = JSON.parse(readFileSync(filename(compare), 'utf8'));
    assert.equal(base.fingerprint, fingerprint);
    assert.deepEqual(
      base.results.map(r => r.id),
      results.map(r => r.id),
    );
    const diffs = {};
    for (const type of ['primary', 'paraphrase', 'contrast', 'literal']) {
      const pairs = results.map((r, i) => [r, base.results[i]]).filter(([a]) => a.type === type);
      diffs[type] = Object.fromEntries(
        Object.entries(fields).map(([k, f]) => [
          k,
          '+' +
            pairs.filter(([a, b]) => f(a) && !f(b)).length +
            ' / -' +
            pairs.filter(([a, b]) => !f(a) && f(b)).length,
        ]),
      );
    }
    console.table(diffs);
  }
}
run().finally(resetContentStore);
