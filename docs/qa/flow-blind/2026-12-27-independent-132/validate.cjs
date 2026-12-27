'use strict';
const assert = require('node:assert/strict');
const { corpus, sha } = require('./corpus.cjs');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const local = name=>path.join(__dirname,name);
const getJSON=name=>JSON.parse(readFileSync(local(name),'utf8'));
const digest=name=>sha(readFileSync(local(name)));
const quoteKey=q=>q.quote;
function validation() {
  // Source text is read straight from the manifest JSONL and the read-only
  // SQLite passages table. Never use a ranker to define the answer key.
  const { core,poetry,coreVersion,poetryVersion,files }=corpus();
  const rows = [
    ...core.filter(p=>!/[\uE000-\uF8FF]/u.test(p.text)).map(p=>({...p,pack:'core'})),
    ...poetry.map(p=>({...p,pack:'poetry'})),
  ];
  const questions = getJSON('questions.json');
  const references = new Map(), pairs = new Map(), inputs = new Set(), owners=new Set();
  const checkReference=(ref,packs)=>{
    if (!references.has(quoteKey(ref))) {
      assert.ok(ref.quote.length>=6);
      const locations=[];
      for(const row of rows){
        const start=row.text.indexOf(ref.quote); if(start<0) continue;
        locations.push({
          pack:row.pack, source:row.source, chapter:row.chapter,
          ...(row.id ? {id:row.id} : {section:row.section}),
          start, end:start+ref.quote.length, textSHA256:sha(row.text)
        });
      }
      references.set(quoteKey(ref),locations);
    }
    const locations=references.get(quoteKey(ref)).filter(p=>packs.includes(p.pack));
    assert.ok(locations.some(loc=>loc.source===ref.source), 'Not found verbatim in named work: '+ref.source);
    return locations;
  };
  for(const q of questions) {
    assert.match(q.id,/^[CPF]\d\d[ab]$/);
    assert.ok(['core','core+poetry'].includes(q.packs.join('+')));
    assert.ok(['contrast','rewrite'].includes(q.kind));
    assert.ok(q.terms.length>=2&&q.terms.length<=4&&new Set(q.terms).size===q.terms.length);
    assert.ok(q.terms.every(s=>s.length>=2 && s.length<=10 && s.trim()===s));
    assert.match(q.focus,/^[^。！？\n]{8,60}[。！？]$/u);
    const input=JSON.stringify([q.terms,q.focus]);
    assert.ok(!inputs.has(input)); inputs.add(input);
    const targets=checkReference(q.target,q.packs);
    assert.ok(!q.terms.some(s=>q.target.quote.includes(s)));
    for(const s of [...q.terms,q.focus])for(const word of s.matchAll(/(?=(\p{Script=Han}{3}))/gu)) {
      assert.ok(!q.target.quote.includes(word[1]), 'Unchanged quote in '+q.id);
    }
    if(q.foil) {
      const foils=checkReference(q.foil,q.packs);
      assert.ok(q.kind==='contrast');
      assert.ok(!foils.some(a=>targets.some(b=>a.textSHA256===b.textSHA256)));
    }
    const id=q.id.slice(0,-1);
    if(!pairs.has(id)) pairs.set(id,[]);
    pairs.get(id).push(q);
  }
  let rewrites=0, contrasts=0;
  for(const [id,pair] of pairs) {
    assert.deepEqual(pair.map(q=>q.id), [id+'a',id+'b']);
    const [a,b]=pair;
    assert.equal(a.kind,b.kind);
    assert.deepEqual(a.packs,b.packs);
    assert.equal(a.group,b.group);
    assert.notEqual(a.focus,b.focus);
    assert.ok(!a.terms.some(t=>b.terms.includes(t)));
    if(a.kind==='rewrite') {
      assert.deepEqual(a.target,b.target);
      assert.ok(!a.foil&&!b.foil);
      rewrites++;
    } else {
      assert.deepEqual(a.target,b.foil);
      assert.deepEqual(b.target,a.foil);
      contrasts++;
    }
    const targets = a.kind==='rewrite'?[a]:[a,b];
    for(const q of targets){assert.ok(!owners.has(q.target.quote));owners.add(q.target.quote);}
  }
  assert.ok(rewrites>=36 && contrasts>=10);
  return {questions,references:Object.fromEntries(references),coreVersion,poetryVersion,files,rewrites,contrasts};
}
module.exports = { validation, local, getJSON, digest };
