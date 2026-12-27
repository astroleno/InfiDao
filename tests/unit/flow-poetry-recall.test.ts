/** @jest-environment node */
import { cueStrength, readingCues } from '@/lib/content/reading-cues';
import { resetContentStore, searchPoetry } from '@/lib/content/store';

const images = (terms: string[], focus = '') => readingCues(terms, focus, 'poetry');

test('counted objects and aliases supply dictionary keys only, with at least one planned image', () => {
  const pair = images(['松树', '泉水']);
  expect(pair).toHaveLength(2);
  expect(images(['一棵松', '一眼泉', '某人写在手账上的私语'])).toEqual(pair);
  expect(images(['松树'], '泉水、石头、月光')).toEqual(pair);
  expect(images(['心情'], '松树、泉水')).toEqual([]);
  expect(images(['放松', '泉水'])).toEqual([]);
  expect(images(['船', '舟', '一艘船'])).toEqual([]);
});

test('one word cannot stand in for two images and isolated glyphs cannot meet across sentences', () => {
  const lotus = images(['荷叶', '荷花']);
  expect(cueStrength('菡萏發荷花。', lotus)).toBe(0);
  expect(cueStrength('接天蓮葉無窮碧，映日荷花別樣紅。', lotus)).toBeGreaterThan(0);
  const pair = images(['松树', '泉水']);
  expect(cueStrength('松。泉', pair)).toBe(0);
  expect(cueStrength('松間' + '風'.repeat(65) + '清泉', pair)).toBe(0);
});

const withPoetry = process.getBuiltinModule?.('node:sqlite') ? describe : describe.skip;
withPoetry('poetic scenes in the installed pack', () => {
  afterAll(resetContentStore);

  test.each([
    { terms: ['一轮月', '一棵松', '一眼泉'], focus: '我记得的是水在石头上流。', line: '明月松間照，清泉石上流。' },
    { terms: ['平原', '一颗星', '大河', '月亮'], focus: '想起在外旅行时的景物。', line: '星垂平野闊，月湧大江流。' },
    { terms: ['山里坐着', '看白云飘起来', '水流尽'], focus: '在山中走走停停。', line: '行到水窮處，坐看雲起時。' },
    { terms: ['家乡', '老人', '孩子认不出我'], focus: '离家多年后回去。', line: '兒童相見不相識，笑問客從何處來。' },
    { terms: ['朋友', '坐船', '远去', '看不见'], focus: '', line: '孤帆遠影碧山盡，唯見長江天際流。' },
    { terms: ['戰亂', '寫封信'], focus: '', line: '烽火連三月，家書抵萬金。' },
  ])('brings the actual text of $line into the first three poems', async ({ terms, focus, line }) => {
    const rows = await searchPoetry([...terms, focus].join(' '), 32, terms, images(terms, focus));
    const match = rows.slice(0, 3).find(row => row.passage.text.includes(line));
    expect(match?.score).toBeLessThan(.999);
  });

  test('an exact quotation retains priority and operational questions stay out', async () => {
    const quote = '孤舟蓑笠翁，獨釣寒江雪';
    const terms = ['月光', '松树', '泉水', '石头', quote];
    const groups = images(terms);
    const rows = await searchPoetry(terms.join(' '), 12, terms, groups);
    expect(rows[0]?.passage.text).toContain(quote);
    expect(rows[0]?.score).toBe(.999);
    expect(await searchPoetry('今晚会不会下雪，几点开始', 12, terms, groups)).toEqual([]);
  });
});
