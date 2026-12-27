'use strict';
// Exercise the scorer with invented labels only. No corpus and no retrieval code.
const assert = require('node:assert/strict');
const { grade, aggregate, comparison } = require('./metrics.cjs');
const left={source:'source A',quote:'alfa, one'}, right={source:'source B',quote:'bravo, two'};
function synthetic(id, documents, clipped=documents) {
  const contrast = id.startsWith('F');
  const reverse = contrast && id.endsWith('b');
  const q = {id,kind:contrast?'contrast':'rewrite',packs:['core'],group:'fixture',terms:[],focus:'',
    target:reverse?right:left,...(contrast?{foil:reverse?left:right}:{})};
  const rows=documents.map((text,id)=>({text,id}));
  return grade(q,rows,clipped.map((text,sourceId)=>({sourceId,text})),'core');
}
const a=left.quote,b=right.quote,miss='neutral',padding=n=>Array(n).fill(miss);
assert.equal(synthetic('C01a',[]).targetRank,null);
assert.equal(synthetic('C01a',['alfa','one']).targetRank,null);
assert.equal(synthetic('C01a',['alfa one']).targetRank,null);
const clipped = synthetic('C01a',[a],['alfa']);
assert.equal(clipped.targetRank,null);
assert.equal(clipped.uncompactedRank,1);
assert.throws(()=>synthetic('C01a',[a],[b]));
assert.throws(()=>synthetic('C01a',padding(13)));
assert.equal(synthetic('F01a',[a+b]).contrast.top1,'sameRank');
assert.equal(synthetic('F01a',[b,a]).contrast.top6,'foilAhead');
assert.equal(synthetic('F01a',[b,a]).contrast.top1,'foilOnly');
assert.equal(synthetic('F01a',[a,b]).contrast.top6,'targetAhead');
assert.equal(synthetic('F01a',[a,b]).contrast.top1,'targetOnly');
assert.equal(synthetic('F01a',[]).contrast.top12,'neither');
const before = [
  synthetic('C01a',[a]), synthetic('C01b',[...padding(5),a]),
  synthetic('F01a',[a,b]), synthetic('F01b',[...padding(6),b,a])
];
const after = [
  synthetic('C01a',[]), synthetic('C01b',[a]),
  synthetic('F01a',[a,b]), synthetic('F01b',[...padding(11),b])
];
const first=aggregate(before),second=aggregate(after);
assert.equal(first.rewrites.pairs.top1.onlyOne.n,1);
assert.equal(first.rewrites.pairs.top6.both.n,1);
assert.equal(first.contrasts.bothDirections.top6.onlyOne.n,1);
assert.equal(first.contrasts.bothDirections.top12.both.n,1);
assert.equal(second.contrasts.bothDirections.top12.both.n,1);
assert.equal(second.overall.top12.n,3);
assert.deepEqual(comparison(before,after).overall.top1.gained,['C01b']);
assert.deepEqual(comparison(before,after).bothRewrites.top6.lost,['C01']);
assert.equal(comparison(before,after).overall.top6.deltaPercentagePoints,-25);
if(require.main===module) console.log('Synthetic scoring tests passed.');
