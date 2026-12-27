'use strict';
// Run in either checkout. "oldTie" reconstructs the former rare-key
// shortlist for comparison only. New retrieval can use common keys too.
const { resolve } = require('node:path');
const assert = require('node:assert/strict');
const read = path => require(resolve('src/lib', path + '.ts'));
const { candidatesFor, flowCorpus } = read('flow/candidates');
const { compactCandidates } = read('flow/context');
const { readingCues, cueStrength } = read('content/reading-cues');
const { buildLexicalIndex } = read('search/lexical');

const cases = [
  ['环境 熏陶', 'xunzi-1-3', '蓬生麻中，不扶而直'],
  ['周围的人 潜移默化', 'xunzi-1-3', '蓬生麻中，不扶而直'],
  ['青色 染料', 'xunzi-1-1', '青、取之于蓝，而青于蓝'],
  ['水 结冰', 'xunzi-1-1', '冰、水为之，而寒于水'],
  ['积少成多 江河', 'xunzi-1-5', '积水成渊'],
  ['行路 积少成多', 'xunzi-1-5', '不积蹞步，无以致千里'],
  ['学习 超越老师', 'xunzi-1-1', '青、取之于蓝，而青于蓝'],
  ['堆山 最后一筐', 'shangshu-30-3', '为山九仞，功亏一篑'],
  ['堆山 丢掉最后一筐', 'shangshu-30-3', '为山九仞，功亏一篑'],
];

async function diagnose() {
  const corpus = await flowCorpus();
  const rank = buildLexicalIndex(corpus);
  for (const [query, id, text] of cases) {
    const terms = query.split(' ');
    const target = corpus.find(row => row.id === 'rysxguji-' + id);
    assert.ok(target?.text.includes(text));
    const raw = await candidatesFor(terms, '', new Set());
    const { input } = compactCandidates(raw, terms);
    const position = list => list.findIndex(row => (row.id ?? row.sourceId) === target.id && row.text.includes(text)) + 1 || null;
    const cues = readingCues(terms, '', 'core');
    const nearby = [...new Set(cues.flat().flatMap(key => rank.rareMatches(key)))];
    const strength = cueStrength(target.text, cues);
    const oldTie = strength ? nearby.filter(row => cueStrength(row.text, cues) === strength)
      .map(row => ({ source: row.source, length: row.text.length, strength })) : [];
    console.log(JSON.stringify({ query, id: target.id, rawCount: raw.length, rawRank: position(raw),
      inputRank: position(input), onlyLexical: terms.map(term => position(rank(term, 36))), oldTie }));
  }
}
diagnose().catch(error => { console.error(error); process.exitCode = 1; });
