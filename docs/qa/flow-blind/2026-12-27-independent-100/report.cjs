'use strict';
const { existsSync, readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const { gunzipSync } = require('node:zlib');
const { sha } = require('./corpus.cjs');
const { local } = require('./validate.cjs');
// SHA-256 always covers the original JSON bytes, including the final newline.
function readReport(label) {
  assert.ok(['baseline','final'].includes(label));
  const file = local(label+'.json'), archive = file+'.gz';
  const bytes = existsSync(file) ? readFileSync(file) : gunzipSync(readFileSync(archive));
  assert.equal(readFileSync(local(label+'.sha256'),'utf8'),sha(bytes)+'  '+label+'.json\n');
  if (existsSync(file) && existsSync(archive)) assert.ok(bytes.equals(gunzipSync(readFileSync(archive))));
  return JSON.parse(bytes);
}
module.exports = {readReport};
