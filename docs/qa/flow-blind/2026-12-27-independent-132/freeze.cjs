'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {validation,local,digest}=require('./validate.cjs');
assert.ok(!fs.existsSync(local('freeze.json')));
const {questions,references,coreVersion,poetryVersion,files,rewrites,contrasts}=validation();
const json=(name,obj)=>fs.writeFileSync(local(name),JSON.stringify(obj,null,2)+'\n',{flag:'wx',mode:0o444});
json('references.json',references);
const frozenFiles={};
for(const file of ['questions.json','references.json','run.cjs','metrics.cjs','corpus.cjs','validate.cjs','freeze.cjs']){
  fs.chmodSync(local(file),0o444);
  frozenFiles[file]=digest(file);
}
json('freeze.json',{
  format:1,baseline:'dcfd66b',frozenAt:new Date().toISOString(),frozenFiles,
  corpus:{coreVersion,poetryVersion,files},
  counts:{questions:questions.length,rewritePairs:rewrites,contrastPairs:contrasts},
  rules:{
    inputs:'Use only free-form modern terms and the focus. No additional semantics, forced IDs, exclusions or model planning.',
    ranking:'Run candidatesFor, then compactCandidates(rows,terms). Score compacted input in its original order, up to 12.',
    exactHit:'First single excerpt containing the entire literal target quote by String.includes. Do not normalize scripts, punctuation or spelling. Multiple editions with the same exact passage count.',
    rank:'One-based rank or null. Uncompacted rank is diagnostic only.',
    rewritePairs:'Both independent phrasings must hit the shared quote by k. The denominator is the number of pairs.',
    contrast:'Each direction ranks an intended quote versus a specified near miss. A win requires the intended quote by k, strictly ahead of the distractor or with distractor absent. Both missing and ties are never wins. Both directions must win for a contrast pair to pass.',
    thresholds:[1,6,12],
    totals:'Overall includes every question including both contrast directions. Separate rates for rewrite-only, contrast-only, scope, target pack and theme. Percentages are rounded to two decimals.'
  }
});
const fingerprint=digest('freeze.json');
fs.writeFileSync(local('SHA256SUMS'),fingerprint+'  freeze.json\n',{flag:'wx',mode:0o444});
console.log('questions.json',frozenFiles['questions.json']);
console.log('freeze.json',fingerprint);
