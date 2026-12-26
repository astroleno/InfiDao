// Default: validate the stored before/after sample without contacting a model.
// --live <index> <arm> runs a single model-backed reading from the current checkout.
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');
const flow = file => require(resolve('src/lib/flow', file + '.ts'));
const { candidatesFor, findFlowPassage } = flow('candidates');
const { flowModelConfig } = flow('model');
const { withFlowModelBudget } = flow('model-budget');
const { runFlow } = flow('service');
const samples = [
  {
    "seed": "學而不思則罔思而不學則殆",
    "scope": [
      "core"
    ],
    "answer": "学而不思，则罔；思而不学，则殆"
  },
  {
    "seed": "明月松间照，清泉石上流",
    "scope": [
      "core",
      "poetry"
    ],
    "answer": "明月松間照，清泉石上流"
  },
  {
    "seed": "穷则独善其身，达则兼善天下",
    "scope": [
      "core"
    ],
    "answer": "穷则独善其身，达则兼善天下"
  },
  {
    "seed": "「學而不思則罔」的下句呢？",
    "scope": [
      "core"
    ],
    "answer": "思而不学，则殆"
  },
  {
    "seed": "请问，姑苏城外寒山寺，下一句是什么？",
    "scope": [
      "core",
      "poetry"
    ],
    "answer": "夜半鐘聲到客船"
  },
  {
    "seed": "春眠不觉晓 下半句",
    "scope": [
      "core",
      "poetry"
    ],
    "answer": "處處聞啼鳥"
  },
  {
    "seed": "床前明月光，疑是地上霜",
    "scope": [
      "core",
      "poetry"
    ],
    "answer": "牀前看月光，疑是地上霜"
  }
];

async function live(index, arm) {
  assert.ok(samples[index] && ['before', 'after'].includes(arm));
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  assert.equal(git('status', '--porcelain', '--', 'src/lib/flow', 'src/lib/content', 'src/lib/search'), '');
  const { seed, scope } = samples[index];
  const row = { index, arm, revision: git('rev-parse', 'HEAD'), model: flowModelConfig().model, calls: 0, events: [] };
  await candidatesFor(['知止','有定'], '', new Set(), undefined, [], scope);
  const budget = {
    reserveModels: async count => { assert.ok(row.calls + count <= 3); },
    chargeModel: async () => { assert.ok(++row.calls <= 3); },
  };
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  try {
    await withFlowModelBudget(budget, () => runFlow({ op: 'open', graph: true, seed, contentPacks: scope, requestId: randomUUID() },
      randomUUID(), AbortSignal.timeout(60000), event => {
        row.events.push(event.type);
        const frame = event.chain?.frames[0];
        if (!frame) return;
        const { sourceId, corpusVersion, textHash, quoteStart, quoteEnd, quote } = frame;
        const passage = { sourceId, corpusVersion, textHash, quoteStart, quoteEnd, quote };
        if (!row.first) { row.firstMs = elapsed(); row.first = passage; }
        if (event.type === 'done' && frame.ready) {
          row.done = passage;
          row.reflection = frame.reflection;
          row.link = frame.knowledge?.relation?.description;
        }
      }));
  } catch (error) {
    row.error = error.code || error.name;
  }
  row.totalMs = elapsed();
  console.log(JSON.stringify(row));
}

async function check() {
  const results = require('./2026-12-26-reader-cases-results.json');
  assert.equal(results.length, samples.length * 2);
  for (const arm of ['before', 'after']) {
    const rows = results.filter(row => row.arm === arm);
    for (const [index, sample] of samples.entries()) {
      const matched = rows.filter(row => row.index === index);
      assert.equal(matched.length, 1);
      const row = matched[0];
      for (const value of [row.first, row.done]) if (value) {
        const source = await findFlowPassage(value.sourceId, value.corpusVersion);
        assert.ok(source && source.id === value.sourceId && source.corpusVersion === value.corpusVersion);
        assert.equal(createHash('sha256').update(source.text).digest('hex'), value.textHash);
        assert.equal(source.text.slice(value.quoteStart, value.quoteEnd), value.quote);
        if (source.work) assert.ok(sample.scope.includes('poetry'));
      }
      row.match = !!row.done?.quote.includes(sample.answer);
      console.log(arm, index, row.match, row.firstMs, row.totalMs, row.calls, row.error || '', row.done?.quote);
    }
    for (const start of [0, 3]) {
      const group = rows.filter(row => row.index >= start && row.index < start + 3);
      const median = name => group.map(row => row[name]).sort((a,b) => a - b)[1];
      console.log(arm, start ? 'next' : 'original', { count: group.filter(row => row.match).length,
        firstMs: median('firstMs'), totalMs: median('totalMs'), calls: group.reduce((sum, row) => sum + row.calls, 0) });
    }
  }
}
(process.argv[2] === '--live' ? live(Number(process.argv[3]), process.argv[4]) : check())
  .catch(error => { console.error(error.name, error.code || 'check failed'); process.exitCode = 1; });
