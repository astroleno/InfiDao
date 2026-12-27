'use strict';
// Set the working directory to the checkout under test. The same frozen
// query set is read relative to this file, regardless of the checkout.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const bytes = readFileSync(join(__dirname, 'blind.v1.json'));
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  '6c0da5e89ee0afcdb67c911cbfa4c8f30f1e6468ed1ecebf7532331eb31037a1');
const { checks, targets } = JSON.parse(bytes);
const group=process.argv[2]||'core';
const sample=checks.filter(q => (targets[q.key].scope === 'core') === (group==='core'));
const packs=group==='core'?['core']:['core','poetry'];
const { flowCorpus, candidatesFor } = require(join(process.cwd(), 'src/lib/flow/candidates.ts'));
const { compactCandidates } = require(join(process.cwd(), 'src/lib/flow/context.ts'));
const stats = values => {
  const sorted = values.slice().sort((a,b) => a - b);
  return [0.5, 0.95].map(q => +sorted[Math.floor(q * sorted.length)].toFixed(3));
};
const cpu = () => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};
async function run() {
  await flowCorpus();
  const start = cpu();
  await candidatesFor(sample[0].terms, sample[0].focus, new Set(), undefined, [], packs);
  const coldCpu = +(cpu() - start).toFixed(2);
  const wall = [], work = [], chars = [];
  for (let round = 0; round < 6; round++) {
    for (const { terms, focus } of sample) {
      const timer = performance.now(), before = cpu();
      const rows = await candidatesFor(terms, focus, new Set(), undefined, [], packs);
      const { input } = compactCandidates(rows, terms);
      if (round < 2) continue;
      work.push(cpu() - before);
      wall.push(performance.now() - timer);
      chars.push(input.reduce((n, row) => n + row.text.length, 0));
    }
  }
  console.log(JSON.stringify({ group, node: process.version, cases: sample.length, count: work.length, coldCpu,
    cpuMs: stats(work), wallMs: stats(wall), excerptChars: stats(chars) }));
}
run().catch(error => { console.error(error); process.exitCode = 1; });
