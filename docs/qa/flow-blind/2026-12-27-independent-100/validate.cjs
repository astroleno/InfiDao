'use strict';
// Read-only source verification. No retrieval entry points are loaded here.
const assert = require('node:assert/strict');
const { corpus, sha } = require('./corpus.cjs');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const local = name => path.join(__dirname, name);
const getJSON = name => JSON.parse(readFileSync(local(name), 'utf8'));
const digest = name => sha(readFileSync(local(name)));
const hans = getJSON('hans.json');
// Character folds are used only to catch leakage, never for scoring.
const normalize = s => [...s.normalize('NFKC')].filter(c => /\p{Script=Han}/u.test(c)).map(c => hans[c] ?? c).join('');
const termKey = terms => terms.map(normalize).sort().join('|');
function priorDecks() {
  const fingerprints = {}, inputs = new Set(), prompts = new Set(), quotes = new Set();
  function prior(name) {
    const file = 'docs/qa/flow-blind/' + name;
    const bytes = readFileSync(file);
    fingerprints[file] = sha(bytes);
    return bytes.toString('utf8');
  }
  function add(terms, focus, quote) {
    if (terms.length) inputs.add(termKey(terms));
    if (focus) prompts.add(normalize(focus));
    quotes.add(normalize(quote));
  }
  const a = JSON.parse(prior('2026-12-27-independent-132/questions.json'));
  const b = JSON.parse(prior('2026-12-27-modern-v9/blind.v1.json'));
  // Read only the three string-pair lists. Never execute a previous replay.
  const c = prior('2026-12-27-read15.cjs').split('async function replay')[0];
  const pairs = [...c.matchAll(/\['([^']+)', '([^']+)'\]/gu)];
  assert.deepEqual([a.length,b.checks.length,pairs.length],[132,124,24]);
  for (const q of a) add(q.terms, q.focus, q.target.quote);
  for (const q of b.checks) add(q.terms, q.focus, b.targets[q.key].quote);
  for (const t of Object.values(b.targets)) quotes.add(normalize(t.quote));
  for (const [,clues,expected] of pairs) add(clues.split(' '), clues, expected);
  assert.ok(!quotes.has(''));
  return {fingerprints,inputs,prompts,quotes};
}
function noOverlap(q, text) {
  const doc = normalize(text);
  for (const term of q.terms) {
    assert.ok(!doc.includes(normalize(term)), 'Term copied from source: ' + q.id);
  }
  for (const input of [...q.terms,q.focus]) {
    for (const m of normalize(input).matchAll(/(?=(\p{Script=Han}{3}))/gu)) {
      assert.ok(!doc.includes(m[1]), 'Three characters copied from passage: ' + q.id);
    }
  }
}
function validation() {
  const { core,poetry,coreVersion,poetryVersion,files } = corpus();
  const rows = [
    ...core.map(p=>({...p,pack:'core'})),
    ...poetry.map(p=>({...p,pack:'poetry'})),
  ];
  const old = priorDecks();
  const questions = getJSON('questions.json');
  const references = new Map(), pairs = new Map();
  const prompts = new Set(old.prompts), inputs = new Set(old.inputs), usedPassages = new Set();
  const sources = new Set();
  let coreTargets = 0, multiSentence = 0;
  function checkReference(q) {
    const {source,quote} = q.target;
    assert.ok(quote.length>=6);
    const matches = rows.filter(row=>row.text.includes(quote));
    assert.equal(matches.length,1,'Literal excerpt must identify exactly one passage: '+q.id);
    const [p] = matches, start = p.text.indexOf(quote);
    assert.equal(p.text.lastIndexOf(quote),start);
    assert.equal(p.source,source);
    assert.ok(q.packs.includes(p.pack));
    assert.ok(p.chapter && source);
    assert.ok(!/[\uE000-\uF8FF]/u.test(p.text));
    if (q.id.startsWith('C')) assert.equal(p.pack,'core');
    if (q.id.startsWith('P')) assert.equal(p.pack,'poetry');
    const norm = normalize(p.text), key = normalize(quote);
    for (const oldQuote of old.quotes) {
      assert.ok(!norm.includes(oldQuote) && !oldQuote.includes(key),'Existing target or passage: '+q.id);
    }
    noOverlap(q,p.text);
    sources.add(source);
    if (p.pack==='core') coreTargets++;
    references.set(quote,[{
      pack:p.pack,source:p.source,chapter:p.chapter,
      ...(p.id ? {id:p.id} : {section:p.section}),
      start,end:start+quote.length,textSHA256:sha(p.text)
    }]);
  }
  for (const q of questions) {
    assert.match(q.id,/^(?:[CP](?:0[1-9]|1\d|20)|F(?:0[1-9]|10))[ab]$/);
    assert.ok(['core','core+poetry'].includes(q.packs.join('+')));
    assert.equal(q.kind,q.id[0]==='F'?'contrast':'rewrite');
    assert.ok(['自然','日常','古事','抽象'].includes(q.group));
    assert.ok(q.terms.length>=2 && q.terms.length<=4 && new Set(q.terms).size===q.terms.length);
    assert.ok(q.terms.every(s=>/^\p{Script=Han}{2,10}$/u.test(s)));
    assert.match(q.focus,/^[^\n]{8,60}[。！？]$/u);
    if (/[。！？]/u.test(q.focus.slice(0,-1))) multiSentence++;
    const prompt = normalize(q.focus), input = termKey(q.terms);
    assert.ok(!prompts.has(prompt) && !inputs.has(input),'Repeated query: '+q.id);
    prompts.add(prompt); inputs.add(input);
    checkReference(q);
    const id=q.id.slice(0,-1);
    if(!pairs.has(id)) pairs.set(id,[]);
    pairs.get(id).push(q);
  }
  let rewrites=0,contrasts=0;
  const owned = new Set();
  for (const [id,pair] of pairs) {
    assert.deepEqual(pair.map(q=>q.id), [id+'a',id+'b']);
    const [a,b]=pair;
    assert.equal(a.kind,b.kind);
    assert.deepEqual(a.packs,b.packs);
    assert.equal(a.group,b.group);
    assert.ok(!a.terms.some(t=>b.terms.includes(t)));
    if(a.kind==='rewrite') {
      assert.deepEqual(a.target,b.target);
      assert.ok(!a.foil&&!b.foil);
      rewrites++;
    } else {
      assert.deepEqual(a.target,b.foil);
      assert.deepEqual(b.target,a.foil);
      noOverlap(a,a.foil.quote);
      noOverlap(b,b.foil.quote);
      contrasts++;
    }
    for (const q of a.kind==='rewrite'?[a]:pair) {
      const key=normalize(q.target.quote), [loc]=references.get(q.target.quote);
      assert.ok(!usedPassages.has(loc.textSHA256));
      for(const prior of owned) assert.ok(!prior.includes(key)&&!key.includes(prior));
      owned.add(key); usedPassages.add(loc.textSHA256);
    }
  }
  assert.deepEqual([questions.length,rewrites,contrasts,references.size,coreTargets],[100,40,10,60,50]);
  assert.equal(questions.filter(q=>q.packs.length===1).length,48);
  const distribution = selector => Object.fromEntries(Object.entries(Object.groupBy(questions,selector)).map(([k,v])=>[k,v.length]));
  const counts={questions:questions.length,rewritePairs:rewrites,contrastPairs:contrasts,
    passages:usedPassages.size,sourceTitles:sources.size,coreTargets,poetryTargets:questions.length-coreTargets,
    multiSentence,byTheme:distribution(q=>q.group),terms:distribution(q=>q.terms.length),scope:distribution(q=>q.packs.join('+'))};
  return {questions,references:Object.fromEntries(references),coreVersion,poetryVersion,files,
    previous:old.fingerprints,rewrites,contrasts,counts};
}
module.exports = {validation,local,getJSON,digest};
if (require.main===module) console.log(validation().counts);
