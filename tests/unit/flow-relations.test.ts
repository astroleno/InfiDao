/** @jest-environment node */
import { reviewRelations } from '@/lib/flow/relations';
import { flowJson } from '@/lib/flow/model';
import type { FlowFrame } from '@/lib/flow/contracts';
jest.mock('@/lib/flow/model', () => ({ flowJson: jest.fn() }));
const frame: FlowFrame = { id: 'f', ordinal: 1, sourceId: 'source', quote: '物有本末，事有终始。',
  corpusVersion: 'v1', textHash: 'hash', quoteStart: 0, quoteEnd: 12, source: '大学', chapterLabel: '经一章',
  fullText: '物有本末，事有终始。', meaning: '事物有根本与末节。', reflection: '试着分清先后。',
  reflectionSpans: [{ text: '试着分清' }, { text: '先后', anchorId: 'a' }, { text: '。' }],
  anchors: [{ id: 'a', label: '先后', sense: '事情的次序', direction: '次序与开始', terms: ['先后'],
    target: { sourceId: 'other', quote: '知所先后，则近道矣。', meaning: '辨明次序。' } }], provenance: 'model', ready: true };

test('an easy quotation seals an empty gloss and streams its connection without reinstating paraphrase', async () => {
  const published: FlowFrame[] = [];
  const result = { id: 'f', relevant: true, meaning: '', reflection: '可以先挑出此刻最要紧的一件事，看看其余安排能否围绕它展开。', anchorIds: [] };
  jest.mocked(flowJson).mockImplementationOnce(async (prompt, _input, _signal, stream) => {
    expect(prompt).toContain('易懂经句必须 meaning=""');
    await stream?.onProgress({ frames: [{ id: 'f', relevant: true, meaning: '' }] });
    await stream?.onProgress({ frames: [result] });
    return { frames: [result] };
  });
  const [reviewed] = await reviewRelations([frame], '', '先后', [], new AbortController().signal, undefined,
    async value => { published.push(value); });
  expect(published[0]).toMatchObject({ meaning: '', reflection: '', settled: { meaning: true, reflection: false } });
  expect(published[1]).toMatchObject({ meaning: '', reflection: result.reflection, settled: { meaning: true, reflection: true } });
  expect(reviewed?.meaning).toBe('');
  expect(reviewed?.reflection).toBe(result.reflection);
});

test('review cannot introduce targets or change a verified quotation', async () => {
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ id: 'f', relevant: true, meaning: frame.meaning, reflection: '可以从先后辨别轻重。', anchorIds: ['a', 'invented'] }] });
  const result = await reviewRelations([frame], '', '本末', [], new AbortController().signal);
  expect(result[0]!.quote).toBe(frame.quote);
  expect(result[0]!.anchors).toEqual([{ ...frame.anchors[0], surface: 'reflection', start: 3, end: 5 }]);
  expect(result[0]!.reflectionSpans.map(span => span.text).join('')).toBe(result[0]!.reflection);
});

test('a selected review that omits meaning cannot certify draft text or stream its reflection', async () => {
  const published: FlowFrame[] = [];
  const result = { frames: [{ id: 'f', relevant: true, reflection: '可以分清本末与轻重。', anchorIds: [] }] };
  jest.mocked(flowJson).mockImplementationOnce(async (_prompt, _input, _signal, stream) => {
    await stream?.onProgress({ frames: [{ id: 'f', relevant: true }] });
    await stream?.onProgress(result);
    return result;
  });
  await expect(reviewRelations([frame], '', '先后', [], new AbortController().signal, undefined,
    async value => { published.push(value); })).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(published).toHaveLength(1);
  expect(published[0]).toMatchObject({ meaning: '', reflection: '', settled: { meaning: false, reflection: false } });
});

test.each(['', '  保留的原文解释。\n'])('preserves settled meaning and reflection verbatim (%j)', async text => {
  const stored = { ...frame, meaning: text, reflection: text, settled: { meaning: true, reflection: true } };
  const result = { frames: [{ id: 'f', relevant: true, anchorIds: [] }] };
  const published: FlowFrame[] = [];
  jest.mocked(flowJson).mockImplementationOnce(async (_prompt, _input, _signal, stream) => {
    await stream?.onProgress({ frames: [{ ...result.frames[0], meaning: '另写释义。', reflection: '另写短解。' }] });
    return result;
  });
  const final = await reviewRelations([stored], '', '先后', [], new AbortController().signal, undefined,
    async value => { published.push(value); });
  expect(published[0]).toMatchObject({ meaning: text, reflection: text, settled: stored.settled });
  expect(final[0]).toMatchObject({ meaning: text, reflection: text, settled: stored.settled });
});

test('a resumed frame can stream its new reflection when meaning has already been settled', async () => {
  const stored = { ...frame, meaning: '', settled: { meaning: true, reflection: false } };
  const result = { frames: [{ id: 'f', relevant: true, reflection: '可以分清本末与轻重。', anchorIds: [] }] };
  const published: FlowFrame[] = [];
  jest.mocked(flowJson).mockImplementationOnce(async (_prompt, _input, _signal, stream) => {
    await stream?.onProgress(result);
    return result;
  });
  const final = await reviewRelations([stored], '', '先后', [], new AbortController().signal, undefined,
    async value => { published.push(value); });
  expect(published[0]).toMatchObject({ meaning: '', reflection: result.frames[0]!.reflection,
    settled: { meaning: true, reflection: true } });
  expect(final[0]).toMatchObject({ meaning: '', reflection: result.frames[0]!.reflection });
});

test.each([['another', '', 'RELATION_UNVERIFIED'], ['f', '改写已经交付的释义。', 'FRAME_CHANGED']])(
  'cannot finalize %s with meaning %j after publishing the first review', async (id, meaning, code) => {
    const published: FlowFrame[] = [];
    const first = { id: 'f', relevant: true, meaning: '' };
    const final = { ...first, id, meaning, reflection: '可以分清本末与轻重。', anchorIds: [] };
    jest.mocked(flowJson).mockImplementationOnce(async (_prompt, _input, _signal, stream) => {
      await stream?.onProgress({ frames: [first] });
      await stream?.onProgress({ frames: [final] });
      return { frames: [final] };
    });
    await expect(reviewRelations([frame, { ...frame, id: 'another' }], '', '先后', [], new AbortController().signal, undefined,
      async value => { published.push(value); })).rejects.toMatchObject({ code });
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ id: 'f', meaning: '', reflection: '', settled: { meaning: true, reflection: false } });
  });

test('unsettled prose is explicitly a draft rather than the reviewer output to copy', async () => {
  const accepted = { advance: '分辨本末与先后不同', id: 'f', relevant: true, meaning: '', reflection: '先后还需根据具体行动判断。', anchorIds: [] };
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [accepted] });
  await reviewRelations([frame], '', '先后', [], new AbortController().signal);
  const input = jest.mocked(flowJson).mock.calls.at(-1)![1] as { frames: Array<Record<string, unknown>> };
  expect(input.frames[0]).toMatchObject({ draft: { meaning: frame.meaning, angle: frame.reflection } });
  expect(input.frames[0]).not.toHaveProperty('reflection');
  expect(input.frames[0]).not.toHaveProperty('meaning');
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [accepted] });
  await reviewRelations([{ ...frame, settled: { meaning: true, reflection: true } }], '', '先后', [], new AbortController().signal);
  const settled = jest.mocked(flowJson).mock.calls.at(-1)![1] as { frames: Array<Record<string, unknown>> };
  expect(settled.frames[0]).toMatchObject({ meaning: frame.meaning, reflection: frame.reflection });
});
test('review preserves valid original and meaning links even when their labels are absent from reflection', async () => {
  const expanded: FlowFrame = { ...frame, anchors: [
    { ...frame.anchors[0]!, id: 'q', surface: 'quote', label: '本末' },
    { ...frame.anchors[0]!, id: 'm', surface: 'meaning', label: '根本' },
    ...frame.anchors,
  ] };
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ id: 'f', relevant: true, meaning: frame.meaning, reflection: '可以从先后辨别轻重。', anchorIds: ['q', 'm', 'a'] }] });
  const [result] = await reviewRelations([expanded], '', '本末', [], new AbortController().signal);
  expect(result!.anchors.map(anchor => [anchor.id, anchor.surface])).toEqual([['q', 'quote'], ['m', 'meaning'], ['a', 'reflection']]);
  for (const anchor of result!.anchors) {
    expect(result![anchor.surface!].slice(anchor.start, anchor.end)).toBe(anchor.label);
    expect(anchor.target).toEqual(frame.anchors[0]!.target);
  }
  expect(result!.reflectionSpans.filter(span => span.anchorId).map(span => span.anchorId)).toEqual(['a']);
});
test('unrelated nodes and ungrounded links disappear instead of being made clickable', async () => {
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ id: 'f', relevant: false, reflection: '未找到合适联系。', anchorIds: [] }] });
  expect(await reviewRelations([frame], '', '本末', [], new AbortController().signal)).toEqual([]);
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ id: 'f', relevant: true, meaning: '', reflection: '可以辨别轻重。', anchorIds: ['a'] }] });
  const result = await reviewRelations([frame], '', '本末', [], new AbortController().signal);
  expect(result[0]!.anchors).toEqual([]);
  expect(result[0]!.reflectionSpans).toEqual([{ text: '可以辨别轻重。' }]);
});

test('review removes a rejected branch while preserving the accepted parent and its quote', async () => {
  const conflict: FlowFrame = { ...frame, quote: '何以报德？以直报怨，以德报德。',
    reflection: '不撕破脸也可以分清是非。', anchors: [{ ...frame.anchors[0]!, id: 'boundary', label: '是非',
      sense: '公正的边界', direction: '如何维护是非边界',
      target: { sourceId: 'other', quote: '不患无位，患所以立。', meaning: '不忧没有地位，忧自己凭何立身。' } }] };
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ id: 'f', relevant: true, meaning: '',
    reflection: '不撕破脸也可以分清是非。', anchorIds: [] }] });
  const result = await reviewRelations([conflict], '同事冒领功劳，我生气，又不想闹僵。', '维护公正边界', [], new AbortController().signal);
  expect(result[0]!.quote).toBe(conflict.quote);
  expect(result[0]!.anchors).toEqual([]);
  const prompt = jest.mocked(flowJson).mock.calls.at(-1)![0];
  expect(prompt).toContain('逐一核对每个入口');
  expect(prompt).toContain('「事父母能竭其力」讲侍奉父母时尽力。原句没有界定照护者应在何处停下');
  expect(prompt).toContain('应说明这是读者处境提出的问题');
  expect(prompt).toContain('心理归因必须有 seed 的明确依据');
});

test('review sees the actual quote context beyond the old prefix and the actively chosen word', async () => {
  const expanded = { ...frame, fullText: '别章。'.repeat(1000) + frame.quote + '上下文。'.repeat(300) };
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ id: 'f', relevant: true, meaning: '', reflection: '可以从先后辨别轻重。', anchorIds: [] }] });
  const readingContext = { word: '先后', surface: 'meaning' as const, source: '大学', quote: frame.quote, before: '分辨', after: '与轻重' };
  await reviewRelations([expanded], '旧的心事', '理解次序', [], new AbortController().signal, readingContext);
  const [prompt, input] = jest.mocked(flowJson).mock.calls.at(-1)!;
  expect(prompt).toContain('seed 仅是来路');
  expect(input).toMatchObject({ readingContext, frames: [{ original: expect.stringContaining(frame.quote) }] });
  expect(input).toHaveProperty('seed', '');
  expect(prompt).toContain('不能绕开所选词');
  expect(prompt).toContain('reflection 只解释 advance 指出的新认识');
  expect(prompt).not.toContain('家庭自主必须');
  expect(prompt).toContain('不能把来路的人物、故事安到新引文上');
  expect(prompt).toContain('20–40字');
  expect((input as any).frames[0].original.length).toBeLessThanOrEqual(640);
});

test('only independently accepted complete paragraphs are published while review is still running', async () => {
  const published: FlowFrame[] = [];
  jest.mocked(flowJson).mockImplementationOnce(async (_system, _input, _signal, stream) => {
    await stream!.onProgress({ frames: [{ id: 'f' }] });
    expect(published).toHaveLength(0);
    await stream!.onProgress({ frames: [{ id: 'f', relevant: true }] });
    expect(published.at(-1)).toMatchObject({ ready: false, meaning: '', reflection: '' });
    await stream!.onProgress({ frames: [{ id: 'f', relevant: true, meaning: '辨别事物的根本与末节。' }] });
    expect(published.at(-1)).toMatchObject({ ready: false, meaning: '辨别事物的根本与末节。',
      settled: { meaning: true, reflection: false } });
    const result = { frames: [{ id: 'f', relevant: true, meaning: '辨别事物的根本与末节。', reflection: '从此处分清先后。', anchorIds: [] }] };
    await stream!.onProgress(result);
    return result;
  });
  const complete = await reviewRelations([frame], '', '本末', [], new AbortController().signal, undefined,
    async value => { published.push(structuredClone(value)); });
  expect(published).toHaveLength(3);
  expect(published[2]).toMatchObject({ ready: false, settled: { meaning: true, reflection: true } });
  expect(complete[0]).toMatchObject({ ready: true, meaning: published[1]!.meaning, reflection: published[2]!.reflection });
});

test('knowledge is independently reviewed and never published with unfinished paragraphs', async () => {
  const proposal = { topics: ['未经核验的主题'], sense: '提议的词义', relation: { type: 'cause' as const, description: '提议的因果。' } };
  const accepted = { topics: ['先后次序'], sense: '事情安排的先后', relation: { type: 'elaboration' as const, description: '从本末进一步考察安排事情时的先后。' } };
  const published: FlowFrame[] = [];
  jest.mocked(flowJson).mockImplementationOnce(async (_prompt, _input, _signal, stream) => {
    await stream!.onProgress({ frames: [{ id: 'f', relevant: true, meaning: '', reflection: '从本末继续分清先后。', knowledge: proposal }] });
    return { frames: [{ id: 'f', relevant: true, meaning: '', reflection: '从本末继续分清先后。', knowledge: accepted, anchorIds: [] }] };
  });
  const context = { word: '先后', surface: 'meaning' as const, source: '大学', quote: frame.quote, before: '分清', after: '次序' };
  const [result] = await reviewRelations([{ ...frame, knowledge: proposal }], '', '先后', [], new AbortController().signal, context,
    async value => { published.push(value); });
  expect(published).toHaveLength(1); expect(published[0]?.knowledge).toBeUndefined();
  expect(result?.knowledge).toEqual(accepted);
});

test('rejected knowledge cannot leak from the generation proposal and root topics do not invent a selected word', async () => {
  const proposal = { sense: '不应出现的词义', topics: ['次序'], relation: { type: 'related' as const, description: '围绕次序继续阅读。' } };
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ id: 'f', relevant: true, meaning: '', reflection: '可以从先后辨别轻重。', anchorIds: [] }] });
  const [without] = await reviewRelations([{ ...frame, knowledge: proposal }], '', '次序', [], new AbortController().signal);
  expect(without?.knowledge).toBeUndefined();
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ id: 'f', relevant: true, meaning: '', reflection: '可以从先后辨别轻重。', knowledge: proposal, anchorIds: [] }] });
  const [root] = await reviewRelations([frame], '', '次序', [], new AbortController().signal);
  expect(root?.knowledge?.sense).toBeUndefined(); expect(root?.knowledge?.topics).toEqual(['次序']);
});

test('root metadata cannot claim that the reader selected a word', async () => {
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ id: 'f', relevant: true, meaning: '', reflection: '可以辨别轻重先后。',
    knowledge: { topics: ['先后'], relation: { type: 'related', description: '所选“先后”说明事情安排的次序。' } }, anchorIds: [] }] });
  const [root] = await reviewRelations([frame], '先后', '先后', [], new AbortController().signal);
  expect(root?.knowledge).toBeUndefined();
});

test('review compares all candidates but delivers only the accepted alternative', async () => {
  const alternative = { ...frame, id: 'alternative', quote: '知所先后，则近道矣。', anchors: [] };
  const rejected = { id: 'f', relevant: false, anchorIds: [] };
  const accepted = { id: 'alternative', relevant: true, meaning: '',
    reflection: '分清本末之后，还需辨别实际行动的先后，轻重不会自动替你排好次序。', anchorIds: [] };
  const published: FlowFrame[] = [];
  jest.mocked(flowJson).mockImplementationOnce(async (_prompt, _input, _signal, stream) => {
    await stream?.onProgress({ frames: [rejected] });
    await stream?.onProgress({ frames: [rejected, accepted] });
    return { frames: [rejected, accepted] };
  });
  const result = await reviewRelations([frame, alternative], '', '先后', [], new AbortController().signal, undefined,
    async value => { published.push(value); });
  expect(result).toHaveLength(1); expect(result[0]!.id).toBe('alternative');
  expect(published.map(value => value.id)).toEqual(['alternative']);
  const [prompt, input] = jest.mocked(flowJson).mock.calls.at(-1)!;
  expect(prompt).toContain('frames 最多1项');
  expect((input as { frames: unknown[] }).frames).toHaveLength(2);
});

test.each([{}, { meaning: null }, { meaning: '', reflection: '' }])(
  'a relevant review with invalid required prose %j leaves room for a verified alternative until arrival', async invalid => {
    const alternative = { ...frame, id: 'alternative' };
    const incomplete = { id: 'f', relevant: true, reflection: '可以从先后辨别轻重。', anchorIds: [], ...invalid };
    const accepted = { ...incomplete, id: alternative.id, meaning: '', reflection: '分清本末之后，还能辨别行动的先后。' };
    const result = { frames: [incomplete, accepted] };
    const published: FlowFrame[] = [];
    const signal = new AbortController().signal;
    jest.mocked(flowJson).mockResolvedValueOnce(result);
    const finalOnly = await reviewRelations([frame, alternative], '', '先后', [], signal);
    expect(finalOnly[0]).toMatchObject({ id: alternative.id, meaning: '' });

    jest.mocked(flowJson).mockImplementationOnce(async (_prompt, _input, _signal, stream) => {
      await stream?.onProgress(result);
      return result;
    });
    const final = await reviewRelations([frame, alternative], '', '先后', [], signal, undefined,
      async value => { published.push(value); });
    expect(final[0]).toMatchObject({ id: alternative.id, meaning: '' });
    expect(published.map(value => value.id)).toEqual([alternative.id]);

    published.length = 0;
    jest.mocked(flowJson).mockImplementationOnce(async (_prompt, _input, _signal, stream) => {
      await stream?.onProgress({ frames: [{ id: frame.id, relevant: true }] });
      await stream?.onProgress(result);
      return result;
    });
    await expect(reviewRelations([frame, alternative], '', '先后', [], signal, undefined,
      async value => { published.push(value); })).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
    expect(published.length).toBeGreaterThan(0);
    expect(published.every(value => value.id === frame.id)).toBe(true);
  });

test('extra independently reviewed candidates cannot extend the single delivered result', async () => {
  const accepted = { id: 'f', relevant: true, meaning: '', reflection: '从本末继续看行动次序。', anchorIds: [] };
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [accepted, { ...accepted, id: 'another' }] });
  const result = await reviewRelations([frame, { ...frame, id: 'another' }], '', '先后', [], new AbortController().signal);
  expect(result).toHaveLength(1); expect(result[0]!.id).toBe('f');
});

test('a root may leave its internal comparison empty when there are no previous readings', async () => {
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ advance: '', id: 'f', relevant: true, meaning: '',
    reflection: '可以从先后辨别轻重。', anchorIds: [] }] });
  const result = await reviewRelations([frame], '本末', '先后', [], new AbortController().signal);
  expect(result).toHaveLength(1);
  expect(result[0]).not.toHaveProperty('advance');
});

test('independent review sees bounded prior explanations and family decision boundaries', async () => {
  const recent = ['甲', '乙', '丙', '丁'].map(quote => ({ source: '论语', quote, reflection: '重复的旧建议' + quote }));
  jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ advance: '尊重不等于交出个人决定权', id: 'f', relevant: true, meaning: '',
    reflection: '尊重关切并不意味着把每个决定交给对方；说明理由，也要承担选择带来的后果。', anchorIds: [] }] });
  await reviewRelations([frame], '家人总替我决定', '尊重与自主', [], new AbortController().signal, undefined, undefined, recent);
  const [prompt, input] = jest.mocked(flowJson).mock.calls.at(-1)!;
  expect(prompt).toContain('不能默认以放弃选择换和气');
  expect(prompt).toContain('不是现代人拥有个人选择的必要条件');
  expect(prompt).toContain('现代引申与古义明确区分');
  expect(prompt).toContain('新区别、条件、代价或理解');
  expect((input as { recentReadings: unknown[] }).recentReadings).toEqual(recent.slice(-3));
});

test('a follow-up without an explicit new understanding is withheld before streaming and rejected', async () => {
  const published: FlowFrame[] = [], repeated = { id: 'f', relevant: true, meaning: '', reflection: '再次分清本末先后。', anchorIds: [] };
  jest.mocked(flowJson).mockImplementationOnce(async (_prompt, _input, _signal, stream) => {
    await stream!.onProgress({ frames: [repeated] });
    return { frames: [repeated] };
  });
  await expect(reviewRelations([frame], '', '先后', [], new AbortController().signal, undefined,
    async value => { published.push(value); }, [{ source: '大学', quote: '物有本末', reflection: '分清本末先后。' }]))
    .rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(published).toEqual([]);
});

test('a novelty claim cannot publish a near-copy of an earlier reflection', async () => {
  const reflection = '职责与亲近发生冲突时，可以先承认代价真实存在，再问自己愿意承担哪一种后果，而不是假装两件事都能兼顾。';
  const repeated = { advance: '这是一个新的理解角度', id: 'f', relevant: true, meaning: '', reflection, anchorIds: [] };
  const published: FlowFrame[] = [];
  jest.mocked(flowJson).mockImplementationOnce(async (_prompt, _input, _signal, stream) => {
    await stream!.onProgress({ frames: [repeated] }); return { frames: [repeated] };
  });
  await expect(reviewRelations([frame], '', '职责与亲近', [], new AbortController().signal, undefined,
    async value => { published.push(value); }, [{ source: '孟子', quote: '前句', reflection }]))
    .rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(published).toEqual([]);
});

test('a word explains its own turn; the next link compares the two immediately adjacent texts', async () => {
  const context = { word: '虑', surface: 'quote' as const, source: '大学', quote: '安而后能虑。', before: '安而后能', after: '。' };
  const prior = [{ source: '中庸', quote: '慎思之，明辨之。', reflection: '思过了，还有一步辨别。' }];
  const reply = (description: string) => ({ frames: [{ id: frame.id, advance: '辨别有了本末这一尺度', relevant: true,
    meaning: '', reflection: '从几件做法里辨出根本，才知道哪件事可以后办。', anchorIds: [],
    knowledge: { topics: ['本末'], sense: '思量', relation: { type: 'elaboration', description } } }] });
  const run = async (description: string, continuing: boolean) => {
    jest.mocked(flowJson).mockResolvedValueOnce(reply(description));
    const [next] = await reviewRelations([frame], '旧心事', '辨明本末', [], new AbortController().signal,
      context, undefined, prior, continuing);
    return next;
  };
  const first = await run('从「虑」到「本末」，思量时要先辨出根本。', false);
  expect(first!.knowledge?.sense).toBe('思量');
  expect(jest.mocked(flowJson).mock.calls.at(-1)![1]).toMatchObject({ seed: '', connectFrom: 'selection' });

  const next = await run('「明辨」要辨什么？「本末」给了一个分辨的次序。', true);
  const [, input] = jest.mocked(flowJson).mock.calls.at(-1)!;
  expect(input).toMatchObject({ connectFrom: 'previous', recentReadings: prior, seed: '',
    frames: [{ source: '大学', chapter: '经一章', quote: frame.quote }] });
  expect(JSON.stringify(input)).not.toContain('旧心事');
  expect(next!.knowledge?.sense).toBeUndefined();
  expect(next!.knowledge?.relation.description).toContain('明辨');
  for (const fabricated of ['上句的「虑」也是区分本末。', '这里的「舍近求远」说明了次序。']) {
    const clean = await run(fabricated, true);
    expect(clean!.knowledge).toBeUndefined();
    expect(clean!.quote).toBe(frame.quote);
    expect(clean!.reflection).toContain('从几件做法里');
  }
});

test('an incomplete optional note drops out without discarding the approved explanation', async () => {
  const context = { word: '虑', surface: 'quote' as const, source: '大学', quote: '安而后能虑。', before: '安而后能', after: '。' };
  for (const knowledge of [{ topics: ['本末'] }, { topics: ['本末'], relation: { type: 'cause' } }]) {
    jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ id: 'f', relevant: true, anchorIds: [],
      meaning: '本末有先后。', reflection: '从本末继续分清先后。', knowledge }] });
    const [result] = await reviewRelations([frame], '', '本末', [], new AbortController().signal, context);
    expect(result?.knowledge).toBeUndefined();
    expect(result?.reflection).toBe('从本末继续分清先后。');
    expect(result?.quote).toBe(frame.quote);
  }
});

test('only literal evidence survives review, including root readings and ordinary quotation marks', async () => {
  const run = async (description: string, selected = false, sense?: string) => {
    const context = { surface: 'quote' as const, source: '大学', word: '知', quote: '知止而后有定。', before: '', after: '止而后有定。' };
    jest.mocked(flowJson).mockResolvedValueOnce({ frames: [{ id: 'f', relevant: true, meaning: '', anchorIds: [],
      reflection: '试着分清先后。', knowledge: { topics: ['本末'], sense, relation: { type: 'elaboration', description } } }] });
    const [answer] = await reviewRelations([frame], '新旧之分', '先后', [], new AbortController().signal,
      selected ? context : undefined);
    expect(answer?.reflection).toBe('试着分清先后。');
    return answer?.knowledge;
  };
  expect(await run('“物有本末”从根本说起。')).toBeDefined();
  for (const fake of ['从“新旧之分”说到本末。', '「本末倒置」是它的结论。', '从“本末说起。', '“物有「本末」”']) {
    expect(await run(fake)).toBeUndefined();
  }
  expect(await run('「知止」辨认方向，“本末”辨认轻重。', true, '“知止”是知道所止。'))
    .toMatchObject({ sense: '“知止”是知道所止。' });
  expect(await run('先看“知止”，再看「本末」。', true, '“终始”指先后。'))
    .toEqual({ topics: ['本末'], relation: { type: 'elaboration', description: '先看“知止”，再看「本末」。' } });
  expect(await run('眼前两句都写了“慎独”。', true)).toBeUndefined();
});
