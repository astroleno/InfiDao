'use strict';
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const {validation,local,getJSON,digest}=require('./validate.cjs');
function checkSeal(){
  const lock=getJSON('freeze.json'),stamp=digest('freeze.json');
  assert.equal(readFileSync(local('SHA256SUMS'),'utf8'),stamp+'  freeze.json\n');
  for(const [file,hash] of Object.entries(lock.frozenFiles)){
    assert.equal(digest(file),hash,'Changed frozen file '+file);
  }
  return {lock,stamp};
}
function checkDeck(lock){
  const deck=validation();
  assert.deepEqual(deck.counts,lock.counts);
  assert.deepEqual(deck.previous,lock.previous);
  assert.deepEqual(deck.files,lock.corpus.files,'The active corpus differs from the baseline.');
  assert.equal(deck.coreVersion,lock.corpus.coreVersion);
  assert.equal(deck.poetryVersion,lock.corpus.poetryVersion);
  assert.deepEqual(deck.references,getJSON('references.json'),'Verified locations changed.');
  return deck;
}
module.exports={checkSeal,checkDeck};
if(require.main===module){
  const {lock,stamp}=checkSeal();
  const {counts}=checkDeck(lock);
  require('./scoring-test.cjs');
  console.log(JSON.stringify({stamp,questions:lock.frozenFiles['questions.json'],counts},null,2));
}
