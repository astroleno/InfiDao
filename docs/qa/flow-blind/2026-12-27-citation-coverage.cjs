'use strict';
// Run with node --import tsx from either checkout. Use the release's
// citation parser for both versions, even if the old code lacks it.
const { join } = require('node:path');
const { supportedCitations, citedWords, citedPhrases } =
  require('../../../src/lib/flow/relation-evidence.ts');
const root = join(process.cwd(), 'src/lib/flow');
const { linkedPassages, readingLinks } = require(join(root, 'reading-links.ts'));
const { branchLinks } = require(join(root, 'reading-links-branches.ts'));
const links = [...readingLinks, ...branchLinks];
const invalid = [];
let quoted = 0, paired = 0;
for (const [from, , to, , description] of links) {
  const sources = [linkedPassages[from][1], linkedPassages[to][1]];
  if (!supportedCitations(description, sources)) invalid.push({ from, to });
  if (citedPhrases(description).length) quoted++;
  const words = citedWords(description).filter(word => [...word].length >= 2);
  if (sources.every(source => words.some(word => source.includes(word)))) paired++;
}
console.log(JSON.stringify({ total: links.length, quoted, paired, invalid }));
