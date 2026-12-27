/** @jest-environment node */
import { readingCues, cueStrength } from '@/lib/content/reading-cues';
import { compactCandidates } from '@/lib/flow/context';
import { candidatesFor } from '@/lib/flow/candidates';
import { resetContentStore, searchPoetry } from '@/lib/content/store';

test('aliases need independent input and nearby, distinct evidence on the same original', () => {
  expect(readingCues(['读书', '学习', '求学'], '功课', 'core')).toEqual([]);
  expect(readingCues(['心情'], '重阳思亲', 'poetry')).toEqual([]);
  const cues = readingCues(['讀書', '溫習'], '反复体会', 'core');
  expect(cueStrength('学而时习之', cues)).toBeGreaterThan(0);
  expect(cueStrength('好学者也，何以为学？', cues)).toBe(0);
  expect(cueStrength('学而' + '中'.repeat(65) + '时习', cues)).toBe(0);
  expect(cueStrength('学而时习', [['学而'], ['而时']])).toBe(0);
});

test('a second occurrence can meet another idea even when the earlier one is too far away', () => {
  const groups = [['夜雨', '雨夜'], ['归期'], ['共话']];
  const distant = '夜雨' + '远'.repeat(65);
  expect(cueStrength(distant + '归期', groups)).toBe(0);
  expect(cueStrength(distant + '归期未有期，巴山夜雨', groups)).toBe(19);
  expect(cueStrength(distant + '归期未有期，巴山夜雨，共话', groups)).toBe(28);
  expect(cueStrength(distant + '夜雨，雨夜，夜雨', groups)).toBe(0);
  expect(cueStrength('夜雨' + '远'.repeat(60) + '归期', groups)).toBe(19);
  expect(cueStrength('夜雨' + '远'.repeat(61) + '归期', groups)).toBe(0);
  expect(cueStrength('夜雨', [['夜雨'], ['']])).toBe(0);
});

test('a colloquial question can suggest a comparison without replacing a pinned head or reviving excluded evidence', async () => {
  const terms = ['雕刻', '持之以恒'];
  const rows = await candidatesFor(terms, '每天只做一点', new Set());
  const carving = rows.find(p => p.text.includes('锲而不舍') && p.text.includes('金石'));
  expect(carving).toBeDefined();
  expect(rows.slice(0, 6)).toContain(carving);
  expect((await candidatesFor(terms, '', new Set([carving!.id]))).map(r => r.id)).not.toContain(carving!.id);
  const pinned = 'rysxguji-lunyu-1-1';
  expect((await candidatesFor(terms, '', new Set(), pinned))[0]?.id).toBe(pinned);
});

test.each([
  ['学习', '思考', '学而不思，则罔'],
  ['只读书', '不动脑', '学而不思，则罔'],
  ['生命', '正义', '舍生而取义'],
  ['性命', '道义', '舍生而取义'],
  ['重任', '苦难', '天将降大任'],
  ['重担', '磨炼', '天将降大任'],
  ['堆土', '风雨', '积土成山'],
  ['站得高', '看得远', '登高而招'],
])('two concrete clues %s and %s retain the original in a compact reading window', async (a, b, original) => {
  const terms = [a, b];
  const rows = await candidatesFor(terms, '', new Set());
  const { input } = compactCandidates(rows, terms);
  expect(input.slice(0, 6).some(row => row.text.includes(original))).toBe(true);
  expect(readingCues([a, a], '', 'core')).toEqual([]);
});

const withPoetry = process.getBuiltinModule?.('node:sqlite') ? describe : describe.skip;
withPoetry('poetic comparisons', () => {
  afterAll(resetContentStore);
  test('two images can lead to one poem without replacing an exact quotation, changing its script or enabling a pack', async () => {
    const terms = ['重陽', '思親'];
    const groups = readingCues(terms, '', 'poetry');
    const rows = await candidatesFor(terms, '', new Set(), undefined, [], ['core', 'poetry']);
    expect(rows.slice(0, 6).some(p => p.work && cueStrength(p.text, groups) > 0)).toBe(true);
    expect((await candidatesFor(terms, '', new Set())).some(p => p.work)).toBe(false);
    const exact = '牀前看月光，疑是地上霜';
    const literal = await searchPoetry([exact, ...terms].join(' '), 12, [exact, ...terms], groups);
    expect(literal[0]!.passage.text).toContain(exact);
    expect(await searchPoetry('重阳机票多少钱', 12, terms, groups)).toEqual([]);
  });
});
