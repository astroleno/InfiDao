/** @jest-environment node */
import { coreReadingPlan, readingCues, cueMatch, cueStrength } from '@/lib/content/reading-cues';
import { compactCandidates } from '@/lib/flow/context';
import { candidatesFor, flowCorpus } from '@/lib/flow/candidates';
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

test('a shorter non-overlapping combination wins even when another alias starts first', () => {
  const groups = [['春风'], ['送客归舟', '渡口'], ['归舟']];
  expect(cueMatch('春风送客归舟渡口', groups)).toEqual({ start: 0, end: 8, strength: 28 });
  expect(cueMatch('春风远行渡口，春风渡口', groups)).toEqual({ start: 7, end: 11, strength: 19 });
});

test('search-only folding preserves UTF-16 ranges even when a mapped glyph changes length', () => {
  const original = '𠮷纁色，目覩。';
  const match = cueMatch(original, [['𫄸色'], ['目睹']]);
  expect(match).toEqual({ start: 2, end: 7, strength: 19 });
  expect(original.slice(match!.start, match!.end)).toBe('纁色，目覩');
  expect(cueStrength('兎走，兔走。', [['兔走'], ['兎走']])).toBe(0);
});

test('an alias, an unverified focus or a distant isolated glyph cannot supply a comparison', () => {
  for (const terms of [
    ['一只兔子', '兎', '兔儿'], ['魚', '鱼肉'], ['日積月累', '积少成多', '积攒'],
    ['耳濡目染', '熏陶'], ['独处', '无人监督'], ['梧桐树', '梧桐'], ['河水', '河流'],
    ['今天', '股票'], ['孟子', '礼记'], ['不愠', '不生气'],
  ]) expect(readingCues(terms, '', 'core')).toEqual([]);
  expect(readingCues(['心情'], '环境对人的熏陶', 'core')).toEqual([]);
  expect(readingCues(['天冷', '松树'], '明天的天气预报', 'core')).toEqual([]);
  expect(readingCues(['梧桐树', '凤凰鸟'], '', 'poetry')).toEqual([]);
  expect(cueStrength('从谏，身正', readingCues(['求生'], '听劝和以身作则', 'core'))).toBe(0);
  expect(cueStrength('君子必慎其独也。', readingCues(['慎独', '独处'], '', 'core'))).toBe(0);
  const concrete = readingCues(['鱼', '熊掌'], '', 'core');
  expect(cueStrength('鱼。熊掌', concrete)).toBe(0);
  expect(cueStrength('鱼' + '远'.repeat(12) + '熊掌', concrete)).toBe(0);
});

test('a planned clue can use a later focus idea without letting two focus ideas win alone', () => {
  const terms = ['读书', '新词汇', '现代汉语', '白话文'];
  const focus = '听劝和思考';
  const plan = coreReadingPlan(terms, focus);
  for (const copy of [plan, structuredClone(plan)]) {
    expect(cueStrength('纳谏，思之', copy)).toBe(0);
    expect(cueStrength('学而不思，则罔', copy)).toBeGreaterThan(0);
  }
  const legacy = readingCues(terms, focus, 'core');
  expect(cueStrength('纳谏，思之', legacy.map(keys => [...keys]))).toBe(0);
});

test('a compound remains one idea and weak roots cannot win over full phrases', () => {
  expect(readingCues(['砍伐树木', '砍树'], '', 'core')).toEqual([]);
  expect(readingCues(['敲响了大钟'], '', 'core')).toEqual([]);
  const ambiguous = readingCues(['一只兔子灯', '水果', '冻结账户'], '', 'core');
  expect(ambiguous.flat().filter(key => ['兔', '兎', '水', '冰'].includes(key))).toEqual([]);
  const pair = readingCues(['礼节', '尊重'], '', 'core');
  expect(cueMatch('敬礼', pair)?.weak).toBe(true);
  expect(cueMatch('敬礼，有礼者敬人', pair)).toEqual({ start: 3, end: 8, strength: 19 });
  const negative = readingCues(['朋友', '不守信用'], '', 'core');
  expect(cueStrength('与朋友交，言而有信', negative)).toBe(0);
  expect(cueStrength('与朋友交而不信乎', negative)).toBeGreaterThan(0);
});

test.each([
  ['周遭 耳濡目染', '蓬生麻中'],
  ['身邊的人 習染', '蓬生麻中'],
  ['江海 日积月累', '积水成渊'],
  ['迈步 点滴', '不积蹞步'],
  ['青色 染布', '青、取之于蓝'],
  ['水結成冰', '冰、水为之'],
  ['念书 后来居上', '取之于蓝'],
  ['一条鱼和熊掌', '鱼，我所欲也'],
  ['自我約束 獨自一人', '小人闲居为不善'],
  ['一只兔子 树桩', '兎走触株'],
  ['一棵梧桐树 凤凰鸟', '凤凰鸣矣'],
  ['學棋 心無旁騖', '使弈秋诲二人弈'],
  ['天气转冷 柏树', '岁寒然后知松柏'],
  ['小孩 跌进井里', '孺子将入於井'],
  ['光阴 流动的水', '逝者如斯'],
  ['对父母提意见', '事父母几谏'],
  ['给朋友劝告', '忠告而善道之'],
  ['交朋友 说话要算数', '与朋友交，言而有信'],
  ['说话谨慎 行动', '讷于言而敏于行'],
  ['治理国家 靠道德', '为政以德'],
  ['信任 粮食 军队', '足食，足兵'],
  ['用刑罚 没有羞耻', '齐之以刑'],
  ['人性 善良', '人性之善'],
  ['礼节 尊重', '有礼者敬人'],
  ['斧头 山林 季节', '斧斤以时入山林'],
  ['砍伐树木 小鸟在鸣叫', '伐木丁丁'],
  ['捕捞 斧头', '数罟不入'],
  ['敲响了大钟 回答问题', '善待问者如撞钟'],
  ['芦苇 晨露', '蒹葭苍苍'],
  ['用羊代替牛 不忍心', '以羊易之'],
  ['不生气 没人理解', '人不知，而不愠'],
  ['孝道 供养 尊敬', '今之孝者'],
  ['富有 贫穷 威逼', '富贵不能淫'],
  ['站得更高 向远处看', '登高而招'],
])('independent evidence from %s is indexable in this edition', async (input, sample) => {
  const groups = readingCues(input.split(' '), '', 'core');
  const passage = (await flowCorpus()).find(row => row.text.includes(sample))!;
  expect(passage).toBeDefined();
  // The index requires at least one real two-character posting. The
  // independent second detail is checked on the same unmodified body.
  expect(groups.flat().some(key => [...key].length >= 2 && passage.text.includes(key))).toBe(true);
  const match = cueMatch(passage.text, groups);
  expect(match?.strength).toBeGreaterThan(0);
  expect(match!.end - match!.start).toBeLessThanOrEqual(64);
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

test('a reader can set aside a subject without losing the requested alternative', () => {
  for (const note of ['排除落井的故事，只关心童蒙教育', '不谈落井，而是想看童蒙', '不是落井而是认字']) {
    expect(cueStrength('今人乍见孺子将入于井。', coreReadingPlan(['小孩', '儿童'], note))).toBe(0);
  }
  expect(cueStrength('足食，足兵，民信之矣。', coreReadingPlan(['百姓'], '不要讨论粮食和军队，关注平民'))).toBe(0);
  expect(cueStrength('问君归期未有期，巴山夜雨涨秋池。',
    readingCues(['夜雨'], '不谈春风，只看归期', 'poetry'))).toBeGreaterThan(0);
});

test('a negated predicate or an exchange cannot supply its opposite', () => {
  for (const term of ['不守信用', '不值得信任', '绝不信任', '并不信任', '不再相信']) {
    const plan = coreReadingPlan(['朋友', term], '');
    expect(cueStrength('朋友有信。', plan)).toBe(0);
    expect(cueStrength('朋友无信。', plan)).toBeGreaterThan(0);
  }
  expect(cueStrength('吾不忍其觳觫，以羊易之。', coreReadingPlan(['以牛代羊', '不忍心'], ''))).toBe(0);
  expect(cueStrength('吾不忍其觳觫，以羊易之。', coreReadingPlan(['用羊代替牛', '不忍心'], ''))).toBeGreaterThan(0);
});

test('a military unit alone cannot corroborate an educator', () => {
  const teaching = coreReadingPlan(['老师', '军队'], '');
  expect(cueStrength('二千有五百人为师，师治兵。', teaching)).toBe(0);
  expect(cueStrength('舞师掌教兵舞。', teaching)).toBe(0);
  expect(cueStrength('兵不利，教不习，师不众。', teaching)).toBe(0);
  expect(cueStrength('吾师教我用兵。', teaching)).toBeGreaterThan(0);
});
