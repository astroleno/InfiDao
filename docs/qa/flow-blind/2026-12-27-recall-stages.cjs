'use strict';
// Run from either the original checkout (9dfef7c) or the checkout under
// comparison. Use the *same* archived 132 questions and missing target set.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const archive = './2026-12-27-independent-132/';
const { corpus, sha } = require(archive + 'corpus.cjs');
const { core, poetry } = corpus();
const { gunzipSync } = require('node:zlib');
const report = JSON.parse(gunzipSync(fs.readFileSync(path.join(__dirname, archive, 'final.json.gz'))));
const refs = require(archive + 'references.json');
const questions = require(archive + 'questions.json');
const read = file => require(path.resolve('src/lib', file + '.ts'));
const { coreReadingPlan, readingCues, cueMatch } = read('content/reading-cues');
const { foldReading } = read('content/reading-forms');
const { buildReadingIndex } = read('flow/reading-index');
const { candidatesFor, flowCorpus } = read('flow/candidates');
const { compactCandidates } = read('flow/context');

async function run() {
  const index = buildReadingIndex(await flowCorpus());
  const data = { core, poetry };
  const misses = report.rows.filter(q => !q.uncompactedRank);
  assert.equal(misses.length, 67);
  const rows = [];
  for (const r of misses) {
    const { id, terms, focus, target, targetPack: pack } = r;
    const q = questions.find(x => x.id === id);
    assert.deepEqual(q.target, target);
    const ref = refs[target.quote].find(x => x.source === target.source && x.pack === pack);
    const src = data[pack].find(x => x.source === ref.source && x.chapter === ref.chapter &&
      x.text.slice(ref.start, ref.end) === target.quote && sha(x.text) === ref.textSHA256);
    assert.ok(src, id);
    const text = foldReading(src.text);
    const plan = pack === 'core' ? coreReadingPlan(terms, focus, index.frequency) : readingCues(terms, focus, pack);
    const groups = Array.isArray(plan) ? plan : plan.groups;
    const direct = terms.filter(t => text.includes(foldReading(t)));
    const hits = groups.map(keys => keys.filter(k => text.includes(foldReading(k)))).filter(g => g.length);
    // Diagnostic of the dictionary and proximity path only. A row can
    // enter by other means, e.g. a direct quote, a gloss or a lexical score.
    const stage = groups.length < 2 ? 'plan' : hits.length < 2 ? 'words' :
      !cueMatch(src.text, plan) ? 'window' : 'pair';
    const candidates = await candidatesFor(terms, focus, new Set(), undefined, [], q.packs);
    const { input } = compactCandidates(candidates, terms);
    const rank = entries => entries.findIndex(c => c.text.includes(target.quote) && c.source === target.source) + 1 || null;
    const fullKeys = hits.filter(group => group.some(k => /^\p{Script=Han}{2,}$/u.test(k))).length;
    rows.push({ id, pack, stage, fullKeys, direct: direct.length, matched: hits.length,
      available: groups.length, size: candidates.length, raw: rank(candidates), modelInput: rank(input) });
  }
  const summary = ['core', 'poetry'].map(pack => {
    const group = rows.filter(x => x.pack === pack);
    const count = fn => group.filter(fn).length;
    return { pack, total: group.length, noEntireTerm: count(x => !x.direct),
      plan: count(x => x.stage === 'plan'), words: count(x => x.stage === 'words'),
      window: count(x => x.stage === 'window'), pair: count(x => x.stage === 'pair'),
      raw: count(x => x.raw), input6: count(x => x.modelInput && x.modelInput <= 6),
      input12: count(x => x.modelInput) };
  });
  console.log(JSON.stringify({ summary, rows }, null, 2));
}
run().catch(error => { console.error(error); process.exitCode = 1; });
