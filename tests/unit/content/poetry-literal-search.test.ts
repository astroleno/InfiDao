/** @jest-environment node */
import { searchPoetry, resetContentStore } from '@/lib/content/store';

const withPoetry = process.getBuiltinModule?.('node:sqlite') ? describe : describe.skip;

withPoetry('literal Flow planning terms', () => {
  afterAll(resetContentStore);

  test.each([
    { terms: ['牀前看月光，疑是地上霜'], focus: '我想找描寫清冷月色的古詩', title: '靜夜思', author: '李白',
      quote: '牀前看月光，疑是地上霜。' },
    { terms: ['大江東去', '浪淘盡', '千古風流人物'], focus: '怀古历史自我失意', title: '念奴娇', author: '苏轼',
      quote: '大江东去，浪淘尽、千古风流人物。' },
    { terms: ['宮粉雕痕', '仙雲墮影', '無人野水荒灣'], focus: '春景 花開 離別 涼風 心情', title: '高阳台', author: '吴文英',
      quote: '宫粉雕痕，仙云堕影，无人野水荒湾。' },
  ])('keeps the verified $title quotation ahead of broad focus results', async ({ terms, focus, title, author, quote }) => {
    const broad = [...terms, focus].join(' ');
    const matches = await searchPoetry(broad, 12, terms);
    expect(matches[0]).toMatchObject({ score: .999, passage: { workTitle: title, work: { author } } });
    expect(matches[0]?.passage.text).toContain(quote);
  });

  test('does not turn short imagery or a different edition into literal matches', async () => {
    const broad = '床前明月光，疑是地上霜 我想念家乡';
    const ordinary = await searchPoetry(broad, 12);
    const withLiterals = await searchPoetry(broad, 12, ['明月', '思归', '床前明月光']);
    expect(withLiterals.every(result => result.score < .999)).toBe(true);
    expect(await searchPoetry(broad, 12, ['明月', '思归'])).toEqual(ordinary);
  });
});
