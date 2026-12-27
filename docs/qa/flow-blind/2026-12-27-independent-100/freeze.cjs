'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {validation,local,digest}=require('./validate.cjs');
assert.ok(!fs.existsSync(local('freeze.json')));
require('./scoring-test.cjs');
const {references,coreVersion,poetryVersion,files,counts,previous}=validation();
const json=(name,obj)=>fs.writeFileSync(local(name),JSON.stringify(obj,null,2)+'\n',{flag:'wx',mode:0o444});
json('references.json',references);
const frozenFiles={};
for(const file of ['questions.json','references.json','run.cjs','metrics.cjs','corpus.cjs','validate.cjs','freeze.cjs','hans.json','check.cjs','audit.cjs','report.cjs','scoring-test.cjs','protocol.md']){
  fs.chmodSync(local(file),0o444);
  frozenFiles[file]=digest(file);
}
json('freeze.json',{
  format:2,baseline:'9dfef7cf4dc152dea2815dceb0d2a79a6afbd051',frozenAt:new Date().toISOString(),frozenFiles,
  corpus:{coreVersion,poetryVersion,files},
  counts,previous,
  rules:{
    isolation:'Independently authored using the manifest corpus and prior question sets only. Freeze before baseline and final. No case selection by retrieval performance.',
    uniqueness:'Identify exactly one full-corpus passage per literal answer, reject old targets in the same passage and reject duplicate prompts or term sets. The two forms of a rewrite have separate prompts and disjoint term sets.',
    leakage:'For validation only, fold traditional forms with hans.json and discard punctuation. No copied search term or three-character sequence in the source passage. Apply the same guard against the paired distractor quote.',
    inputs:'Use only free-form modern terms and the focus. No additional semantics, forced IDs, exclusions or model planning.',
    ranking:'Run candidatesFor, then compactCandidates(rows,terms). Score compacted input in its original order, up to 12.',
    exactHit:'First single excerpt containing the entire literal target quote by String.includes. Do not normalize scripts, punctuation or spelling. All target quotes are globally unique. Require matching source, chapter and pack on each hit.',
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
