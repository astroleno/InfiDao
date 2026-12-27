'use strict';
const assert = require('node:assert/strict');
const thresholds=[1,6,12];
const rate=(n,total)=>({n,total,pct:total?Number((n*100/total).toFixed(2)):null});
const within=(rank,k)=>Number.isInteger(rank)&&rank>=1&&rank<=k;
const atK=fn=>Object.fromEntries(thresholds.map(k=>['top'+k,fn(k)]));
function rank(input,quote) {
  const i=input.findIndex(item=>item.text.includes(quote));
  return i<0 ? null : i+1;
}
function contrastOutcome(target,foil,k){
  const t=within(target,k),f=within(foil,k);
  if(!t&&!f)return 'neither';
  if(!f)return 'targetOnly';
  if(!t)return 'foilOnly';
  if(target===foil)return 'sameRank';
  return target<foil?'targetAhead':'foilAhead';
}
const targetWon=outcome=>['targetOnly','targetAhead'].includes(outcome);
const foilWon=outcome=>['foilOnly','foilAhead'].includes(outcome);
function grade(q,rows,input,targetPack){
  assert.ok(input.length<=12);
  const position=rank(input,q.target.quote);
  const foil=q.foil?rank(input,q.foil.quote):null;
  const candidates=input.map((c,i)=>{
    const full=rows.find(r=>r.id===c.sourceId);
    assert.ok(full&&full.text.includes(c.text)&&c.text.length>0, 'Excerpt not from candidate: '+q.id);
    const pack=full.work?'poetry':'core';
    assert.ok(q.packs.includes(pack),'Out of scope: '+q.id);
    return {rank:i+1,id:c.sourceId,pack,source:c.source,chapter:c.chapter,text:c.text};
  });
  return {id:q.id,pair:q.id.slice(0,-1),kind:q.kind,scope:q.packs.join('+'),theme:q.group,
    targetPack,
    terms:q.terms,focus:q.focus,target:q.target,targetRank:position,
    hits:atK(k=>within(position,k)),
    ...(q.foil?{foil:q.foil,foilRank:foil,contrast:atK(k=>contrastOutcome(position,foil,k))}:{}),
    poolSize:rows.length,uncompactedRank:rank(rows,q.target.quote),candidates};
}
function groupBy(items,fn){
  const groups=new Map();
  for(const item of items) { const key=fn(item); if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item); }
  return groups;
}
function breakdown(items,selector,fn){
  return Object.fromEntries([...groupBy(items,selector)].map(([key,subset])=>[key,fn(subset)]));
}
function summarizeCases(rows){
  return atK(k=>rate(rows.filter(r=>within(r.targetRank,k)).length,rows.length));
}
function summarizePairs(pairs,contrast=false){
  return atK(k=>{
    const pass=r=>contrast?targetWon(r.contrast['top'+k]):within(r.targetRank,k);
    const both=pairs.filter(pair=>pair.every(pass)).length;
    const one=pairs.filter(pair=>pair.filter(pass).length===1).length;
    return {both:rate(both,pairs.length),onlyOne:rate(one,pairs.length),neither:rate(pairs.length-both-one,pairs.length)};
  });
}
function interference(rows){
  return atK(k=>{
    const outcomes=rows.map(r=>r.contrast['top'+k]);
    const count=fn=>rate(outcomes.filter(fn).length,rows.length);
    return {targetWins:count(targetWon),foilWins:count(foilWon),foilVisible:count(o=>!['targetOnly','neither'].includes(o)),
      ...Object.fromEntries(['targetOnly','targetAhead','foilOnly','foilAhead','sameRank','neither'].map(o=>[o,count(x=>x===o)]))};
  });
}
function aggregate(rows){
  const rewrites=rows.filter(r=>r.kind==='rewrite');
  const contrasts=rows.filter(r=>r.kind==='contrast');
  const paired=Array.from(groupBy(rewrites,r=>r.pair).values());
  const opposed=Array.from(groupBy(contrasts,r=>r.pair).values());
  return {
    cases:rows.length, overall:summarizeCases(rows),
    rewrites:{cases:summarizeCases(rewrites),pairs:summarizePairs(paired),
      byScope:breakdown(rewrites,r=>r.scope,summarizeCases),
      pairsByScope:breakdown(paired,pair=>pair[0].scope,summarizePairs),
      byTargetPack:breakdown(rewrites,r=>r.targetPack,summarizeCases),
      pairsByTargetPack:breakdown(paired,pair=>pair[0].targetPack,summarizePairs),
      byTheme:breakdown(rewrites,r=>r.theme,summarizeCases)},
    contrasts:{cases:summarizeCases(contrasts),interference:interference(contrasts),
      bothDirections:summarizePairs(opposed,true),byScope:breakdown(contrasts,r=>r.scope,interference)},
    byScope:breakdown(rows,r=>r.scope,summarizeCases),
    byTheme:breakdown(rows,r=>r.theme,summarizeCases),
    byTargetPack:breakdown(rows,r=>r.targetPack,summarizeCases),
  };
}
function comparison(before,after){
  const changed=(left,right)=>atK(k=>{
    assert.equal(left.length,right.length);
    const gained=[],lost=[];
    let both=0;
    for(let i=0;i<left.length;i++){
      const [id,test]=left[i], [nextId,newTest]=right[i];
      assert.equal(id,nextId);
      const a=test(k),b=newTest(k);
      if(a&&b)both++;else if(a)lost.push(id);else if(b)gained.push(id);
    }
    return {total:left.length,before:both+lost.length,after:both+gained.length,
      deltaPercentagePoints:Number((100*(gained.length-lost.length)/left.length).toFixed(2)),gained,lost};
  });
  const hits=rows=>rows.map(r=>[r.id,k=>within(r.targetRank,k)]);
  const pairs=(rows,kind,fn)=>[...groupBy(rows.filter(r=>r.kind===kind),r=>r.pair)]
    .map(([id,pair])=>[id,k=>pair.every(r=>fn(r,k))]);
  const rewrites=rows=>pairs(rows,'rewrite',(r,k)=>within(r.targetRank,k));
  const contrasts=rows=>rows.filter(r=>r.kind==='contrast').map(r=>[r.id,k=>targetWon(r.contrast['top'+k])]);
  const opposed=rows=>pairs(rows,'contrast',(r,k)=>targetWon(r.contrast['top'+k]));
  return {overall:changed(hits(before),hits(after)),rewriteCases:changed(hits(before.filter(r=>r.kind==='rewrite')),hits(after.filter(r=>r.kind==='rewrite'))),
    bothRewrites:changed(rewrites(before),rewrites(after)),contrastWins:changed(contrasts(before),contrasts(after)),bothDirections:changed(opposed(before),opposed(after))};
}
module.exports={grade,aggregate,comparison};
