import type { PassageRecord } from '@/types';
import type { FlowAnchor, FlowFrame } from './contracts';
import { lexicalBreaks } from './lexemes';
import { OPENING_QUOTE } from './opening';

export const OPENING_EDITION = 'daxue-v1';
const meaning = '知道应当止于何处，心志才有定向。由定而静，由静而安，安定下来才能思虑周详，进而有所获。';
const reflection = '「慮」排在「安」之后。若心里还在几条路之间来回奔走，眼前这件事的轻重先后，又怎么分得清？';

// Editorial links belong only to this edition of the opening. Each target is
// resolved against the active corpus when selected, before streaming its text.
type Link = [sense: string, direction: string, terms: string[], sourceId: string, quote: string];
const links = new Map<string, Link>([
  ['知', ['辨明自己要去的方向', '怎样从事情的本末看出先后？', ['物有本末', '知所先后'],
    'rysxguji-daxue-1-3', '物有本末，事有终始。知所先后，则近道矣。']],
  ['止', ['知道应当安顿在何处', '《大学》怎样借黄鸟落脚说明所止？', ['止于丘隅', '知其所止'],
    'rysxguji-daxue-1-16', '《诗》云：“缗蛮黄鸟，止于丘隅。”子曰：“于止，知其所止，可以人而不如鸟乎？”']],
  ['定', ['有了可以持守的方向', '开口和行事以前，先有所定有什么用？', ['言前定', '事前定'],
    'rysxguji-zhongyong-1-30', '言前定则不跲，事前定则不困，行前定则不疚，道前定则不穷。']],
  ['静', ['心思安静，不受扰乱', '心一直在活动，荀子所说的静如何可能？', ['虚壹而静', '不以梦剧乱知'],
    'rysxguji-xunzi-22-8', '心未尝不动也；然而有所谓静；不以梦剧乱知谓之静。']],
  ['安', ['内心有所安顿', '从安顿自身到开口、行动，要经过什么准备？', ['安其身', '易其心'],
    'rysxguji-zhouyi-66-14', '君子安其身而后动，易其心而后语，定其交而后求。']],
  ['虑', ['安定之后才得以细想', '慎思与发问、辨别和行动如何相接？', ['慎思之', '明辨之'],
    'rysxguji-zhongyong-1-31', '博学之，审问之，慎思之，明辨之，笃行之。']],
  ['得', ['思虑之后有所领会', '孟子怎样说明思与得之间的关系？', ['心之官则思', '思则得之'],
    'rysxguji-mengzi-9-16', '心之官则思，思则得之，不思则不得也。']],
]);

export function isOpeningSource(passage: PassageRecord) {
  return passage.id === 'rysxguji-daxue-1-2' && passage.source === '大学' &&
    passage.corpusVersion === 'guji-core-v1' && passage.text === OPENING_QUOTE;
}

export function completeOpening(frame: FlowFrame): FlowFrame {
  return { ...frame, provenance: 'curated', ready: true, meaning, reflection,
    reflectionSpans: [{ text: reflection }],
    textBreaks: { meaning: lexicalBreaks(meaning), reflection: lexicalBreaks(reflection) } };
}

export function openingLink(frame: FlowFrame, word: { start: number; end: number; label: string; id: string },
  rows: PassageRecord[]): { anchor: FlowAnchor; target: PassageRecord } | undefined {
  const link = links.get(word.label);
  if (!link || frame.provenance !== 'curated' || !frame.ready || frame.ordinal !== 1 ||
      frame.quote !== OPENING_QUOTE || frame.fullText.slice(word.start, word.end) !== word.label) return;
  const [sense, direction, terms, sourceId, quote] = link;
  const source = rows.find(isOpeningSource);
  const target = rows.find(row => row.id === sourceId);
  if (!source || source.textHash !== frame.textHash || source.id !== frame.sourceId || source.corpusVersion !== frame.corpusVersion ||
      !target || target.corpusVersion !== source.corpusVersion || !target.text.includes(quote)) return;
  return { target, anchor: { id: word.id, surface: 'quote', label: word.label, start: word.start, end: word.end,
    sense, direction, terms: [...terms], target: { sourceId, quote, meaning: '' } } };
}
