'use strict';
// Run once from the root of the checkout being evaluated:
//   node --import tsx /absolute/path/to/run.cjs baseline
//   node --import tsx /absolute/path/to/run.cjs final
// This process never plans or calls a model. Only the checked-in retrieval
// functions under process.cwd() see the frozen terms, focus and pack IDs.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {validation,local,getJSON,digest}=require('./validate.cjs');
const {grade,aggregate,comparison}=require('./metrics.cjs');
const {sha}=require('./corpus.cjs');
const baselineLabel='baseline';
const phase=process.argv[2];
const store=(name,obj)=>{
  const file=local(name);
  fs.writeFileSync(file,JSON.stringify(obj,null,2)+'\n',{flag:'wx',mode:0o444});
};
function checkSeal(){
  const lock=getJSON('freeze.json');
  for(const [file,hash] of Object.entries(lock.frozenFiles)) {
    assert.equal(digest(file),hash,'Changed frozen file '+file);
  }
  const stamp=digest('freeze.json');
  assert.equal(fs.readFileSync(local('SHA256SUMS'),'utf8'),stamp+'  freeze.json\n');
  return {lock,stamp};
}
const run=async ()=>{
  assert.ok(phase==='baseline'||phase==='final','Usage: node --import tsx /path/to/run.cjs baseline|final');
  assert.ok(!fs.existsSync(local(phase+'.json')),'Report already exists. This test runs once per checkout.');
  const {lock,stamp}=checkSeal();
  let prior;
  if (phase!==baselineLabel){
    assert.equal(fs.readFileSync(local('baseline.sha256'),'utf8'),digest('baseline.json')+'  baseline.json\n');
    prior=getJSON('baseline.json');
    assert.equal(prior.freezeSHA256,stamp);
    assert.equal(prior.questionsSHA256,lock.frozenFiles['questions.json']);
  }
  const {questions,references,files}=validation();
  assert.deepEqual(files,lock.corpus.files,'The active corpus differs from the baseline.');
  assert.deepEqual(references,getJSON('references.json'),'Verified locations changed.');
  const candidatePath=path.resolve('src/lib/flow/candidates.ts');
  const contextPath=path.resolve('src/lib/flow/context.ts');
  const fileSHA=file=>sha(fs.readFileSync(file));
  const entryHashes={candidates:fileSHA(candidatePath),context:fileSHA(contextPath)};
  const {candidatesFor}=require(candidatePath);
  const {compactCandidates}=require(contextPath);
  assert.equal(typeof candidatesFor,'function');
  assert.equal(typeof compactCandidates,'function');
  const rows=[];
  const startedAt=new Date().toISOString();
  for(const q of questions) {
    const terms=q.terms.slice();
    const raw=await candidatesFor(terms,q.focus,new Set(),undefined,[],q.packs.slice());
    const {input}=compactCandidates(raw,terms);
    const targetPack=references[q.target.quote].find(loc=>loc.source===q.target.source).pack;
    rows.push(grade(q,raw,input,targetPack));
  }
  assert.equal(checkSeal().stamp,stamp);
  assert.equal(fileSHA(candidatePath),entryHashes.candidates,'The code changed during evaluation');
  assert.equal(fileSHA(contextPath),entryHashes.context,'The code changed during evaluation');
  const summary=aggregate(rows);
  const vsBaseline=prior?comparison(prior.rows,rows):undefined;
  const report={phase,freezeSHA256:stamp,questionsSHA256:lock.frozenFiles['questions.json'],
    node:process.version,entryHashes,startedAt,completedAt:new Date().toISOString(),summary,vsBaseline,rows};
  store(phase+'.json',report);
  const resultSHA=digest(phase+'.json');
  fs.writeFileSync(local(phase+'.sha256'),resultSHA+'  '+phase+'.json\n',{flag:'wx',mode:0o444});
  const persisted=getJSON(phase+'.json');
  assert.deepEqual(aggregate(persisted.rows),persisted.summary);
  if (prior) assert.deepEqual(comparison(prior.rows,persisted.rows),persisted.vsBaseline);
  console.log(phase+'  SHA256 '+resultSHA);
  if(prior)console.log(JSON.stringify({overall:summary.overall,
    rewriteCases:summary.rewrites.cases,rewritePairs:summary.rewrites.pairs,
    contrastCases:summary.contrasts.cases,interference:summary.contrasts.interference,
    bothDirections:summary.contrasts.bothDirections,vsBaseline},null,2));
};
run().catch(error=>{console.error(error);process.exitCode=1;});
