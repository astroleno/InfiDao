// Run from the checkout under test with node --import tsx <path to this file>.
// Uses fixed planning terms and local edition data. No model or network.
const { resolve } = require('node:path');
const read = file => require(resolve('src/lib', file + '.ts'));
const { candidatesFor } = read('flow/candidates');
const { compactCandidates } = read('flow/context');
const { readerQuotation } = read('flow/open-seed-quote');
const { readingLinks, linkedPassages } = read('flow/reading-links');
const { resolveContentScope } = read('content/scope');
const { resetContentStore } = read('content/store');

const examples = [
  ['学习 思考', '学而不思，则罔'],
  ['只读书 不动脑', '学而不思，则罔'],
  ['生命 正义', '舍生而取义'],
  ['性命 道义', '舍生而取义'],
  ['重任 苦难', '天将降大任'],
  ['重担 磨炼', '天将降大任'],
  ['堆土 风雨', '积土成山'],
  ['站得高 看得远', '登高而招'],
];
const previous = [
  ['「思而不學則殆」的上一句呢？', '学而不思，则罔；'],
  ['达则兼善天下上半句', '穷则独善其身，'],
  ['“清泉石上流”前一句是什么', '明月松間照，'],
  ['請問，江清月近人的上句怎麼寫？', '野曠天低樹，'],
  ['夜半钟声到客船，上一句是？', '姑蘇城外寒山寺，'],
];

async function replay() {
  const ranks = [];
  for (const [clues, expected] of examples) {
    const terms = clues.split(' ');
    const rows = await candidatesFor(terms, '', new Set());
    const { input } = compactCandidates(rows, terms);
    ranks.push(input.findIndex(row => row.text.includes(expected)) + 1 || null);
  }
  const core = await resolveContentScope(), mixed = await resolveContentScope(['core', 'poetry']);
  if (mixed.unavailable.length) throw new Error('Requires local poetry data');
  const verified = [];
  for (const [i, [seed, expected]] of previous.entries()) {
    const { adjacent } = await readerQuotation(seed, i < 2 ? core : mixed);
    verified.push(!!adjacent && adjacent.quote === expected && adjacent.quoteStart + expected.length === adjacent.range.start &&
      adjacent.passage.text.slice(adjacent.quoteStart, adjacent.range.start) === expected);
  }
  const crossBook = readingLinks.filter(([from, , to]) =>
    linkedPassages[from][0].split('-')[0] !== linkedPassages[to][0].split('-')[0]).length;
  console.log(JSON.stringify({ links: readingLinks.length, crossBook, ranks, verified }));
}
replay().finally(resetContentStore).catch(error => { console.error(error); process.exitCode = 1; });
