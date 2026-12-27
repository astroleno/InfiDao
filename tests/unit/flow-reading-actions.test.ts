import { readingActions } from '@/lib/content/reading-actions';
import { coreReadingPlan, cueMatch } from '@/lib/content/reading-cues';
import { foldReading } from '@/lib/content/reading-forms';
import { flowCorpus } from '@/lib/flow/candidates';

const families = readingActions.map(([modern, classical]) => ({
  words: modern.split(' '), forms: classical.split(' '),
}));

test('each action is one distinct concept with multi-character forms', () => {
  const owner = new Map<string, number>();
  for (const [index, { words, forms }] of families.entries()) {
    for (const group of [words, forms]) {
      expect(new Set(group).size).toBe(group.length);
      for (const term of group) {
        expect(term).toMatch(/^\p{Script=Han}{2,9}$/u);
        const key = foldReading(term);
        expect(owner.get(key) ?? index).toBe(index);
        owner.set(key, index);
      }
    }
  }
});

test('every alias reaches its own family through the planner', () => {
  for (const { words, forms } of families) {
    for (const word of words) {
      expect(coreReadingPlan([word, '赤狐'], '').groups).toContainEqual(forms);
    }
  }
});

test('negation keeps even aliases containing 得 or 了 out of the positive family', () => {
  for (const { words, forms } of families) {
    for (const word of words) {
      expect(coreReadingPlan(['没有' + word, '赤狐'], '').groups).not.toContainEqual(forms);
    }
  }
});

test('every matching expression occurs in at least two books of the searchable edition', async () => {
  const rows = (await flowCorpus()).filter(row => row.corpusVersion === 'guji-core-v1')
    .map(row => ({ title: row.source, text: foldReading(row.text) }));
  const unsupported = families.flatMap(family => family.forms).filter(form => {
    const key = foldReading(form);
    const witnesses = new Set<string>();
    for (const row of rows) {
      if (row.text.includes(key)) witnesses.add(row.title);
      if (witnesses.size >= 2) return false;
    }
    return true;
  });
  expect(unsupported).toEqual([]);
});

test('the same activity can combine with different details in different settings', async () => {
  const rows = await flowCorpus();
  const pairs = [
    ['弹古琴', '美酒', '诗经', '鼓琴，和乐且湛。我有旨酒'],
    ['弹古琴', '打鼓', '墨子', '鸣鼓、弹琴'],
    ['洗澡', '早起', '礼记', '夙兴，沐浴'],
    ['洗澡', '生病', '墨子', '疾病祸祟，必斋戒沐浴'],
    ['丰收', '荒年', '礼记', '丰年不奢，凶年'],
    ['丰收', '闹饥荒', '春秋左传', '饥馑，必有丰年'],
  ] as const;
  for (const [first, second, source, phrase] of pairs) {
    expect(rows.some(row => row.source === source && foldReading(row.text).includes(phrase))).toBe(true);
    expect(cueMatch(phrase, coreReadingPlan([first, second], ''))).toMatchObject({ start: 0, end: phrase.length });
  }
  expect(cueMatch('鼓琴，弹琴。', coreReadingPlan(['弹古琴', '抚琴'], ''))).toBeUndefined();
  expect(cueMatch('鼓琴，和乐且湛。', coreReadingPlan(['弹古琴', '打鼓'], ''))).toBeUndefined();
});
