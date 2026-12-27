'use strict';
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
function sha(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function corpus() {
  const files = {};
  function read(file) { const bytes = readFileSync(file); files[file] = sha(bytes); return bytes; }
  function json(file) { return JSON.parse(read(file).toString('utf8')); }
  const cm = json('data/corpus-manifest.json');
  const pm = json(path.join('data',json('data/content-packs/manifest.json').poetryManifests[0]));
  const core = cm.files.flatMap(file => read(file.path).toString('utf8').split(/\r?\n/).filter(x=>x.trim()).map(x=>JSON.parse(x)));
  const { unpackJSON } = require(path.resolve('shared/content/codec.cjs'));
  const poetry = pm.shards.flatMap(shard=>{
    const file = path.join('data',shard.path);
    if(sha(read(file)) !== shard.sha256) throw Error('poetry checksum: '+file);
    const db = new DatabaseSync(file,{readOnly:true});
    try { return db.prepare('SELECT json FROM passages ORDER BY rowid').all().map(rec=>unpackJSON(rec.json)); }
    finally { db.close(); }
  });
  if (poetry.length !== pm.passages) throw Error('poetry row count');
  return { core,poetry,files,coreVersion:cm.version,poetryVersion:pm.version };
}
module.exports = { corpus, sha };
