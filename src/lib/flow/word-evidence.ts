import type { PassageRecord } from '@/types';
import type { FlowReadingContext } from './contracts';

// Reading notes for the retriever. These are possible comparisons, never
// pre-approved answers. The two sides of the click distinguish homographs.
type Reference = { sourceId: string; phrase: string };
type Comparison = [word: string, context: RegExp, passage: string, phrase: string];
const comparisons: Comparison[] = [
  ['乐', /乐〔乐〕|孰〔乐〕|与民同〔乐〕|与众同〔乐〕/, 'mengzi-2-6', '乐民之乐者，民亦乐其乐'],
  ['乐', /〔乐〕乐|礼〔乐〕|音〔乐〕|闻.{0,3}〔乐〕|〔乐〕之音/, 'liji-17-1', '感于物而动，故形于声'],
  ['乐', /好之.{0,5}〔乐〕之|学.{0,4}〔乐〕之/, 'lunyu-7-17', '发愤忘食，乐以忘忧'],
  ['习', /学.{0,4}〔习〕|传不〔习〕/, 'lunyu-19-3', '日知其所亡，月无忘其所能'],
  ['思', /学.{0,4}〔思〕|〔思〕而不学/, 'mengzi-9-16', '心之官则思，思则得之'],
  ['学', /〔学〕而时习|博〔学〕|好〔学〕/, 'xunzi-1-1', '博学而日参省乎己'],
  ['不耻下问', /〔不耻下问〕/, 'liji-16-16', '善问者如攻坚木，先其易者，后其节目'],
  ['大夫', /刑不上〔大夫〕/, 'hanfeizi-12-7', '刑过不避大臣赏善不遗匹夫'],
  ['择', /〔择〕其善|〔择〕善|〔择〕而从/, 'zhongyong-1-31', '审问之，慎思之，明辨之，笃行之'],
  ['自省', /不贤.{0,5}〔自省〕|内〔自省〕/, 'lunyu-7-20', '择其善者而从之，其不善者而改之'],
  ['愠', /人不知.{0,5}〔愠〕/, 'lunyu-1-12', '不患人之不己知，患不知人也'],
  ['恕', /其〔恕〕|忠〔恕〕|〔恕〕.{0,5}己所不欲|强〔恕〕/, 'lunyu-6-26', '己欲立而立人；己欲达而达人'],
  ['仁', /〔仁〕者爱人|问〔仁〕|为〔仁〕/, 'mengzi-7-25', '爱人者，人恒爱之；敬人者，人恒敬之'],
  ['礼', /〔礼〕之用|以〔礼〕节|〔礼〕.{0,4}和为贵/, 'lunyu-13-23', '君子和而不同，小人同而不和'],
  ['和', /〔和〕而不同|同而不〔和〕/, 'lunyu-1-7', '知和而和，不以礼节之，亦不可行也'],
  ['忠告', /〔忠告〕.{0,5}善道|友.{0,6}〔忠告〕/, 'xunzi-2-1', '非我而当者，吾师也'],
  ['友', /益者.{0,3}〔友〕|以文会〔友〕|〔友〕直/, 'lunyu-12-24', '忠告而善道之，不可则止'],
  ['信', /言.{0,4}〔信〕|与朋友交.{0,3}〔信〕|〔信〕近于义/, 'lunyu-2-17', '人而无信，不知其可也'],
  ['信', /民.{0,3}〔信〕|〔信〕而后劳其民/, 'lunyu-12-11', '自古皆有死，民无信不立'],
  ['过', /〔过〕而不改|有〔过〕|〔过〕则勿惮改/, 'lunyu-19-17', '过也人皆见之，更也人皆仰之'],
  ['不改', /过而〔不改〕/, 'lunyu-19-17', '过也人皆见之，更也人皆仰之'],
  ['怒', /迁〔怒〕|忿〔怒〕|〔怒〕.{0,4}思难/, 'lunyu-16-14', '忿思难'],
  ['敏', /〔敏〕于事|〔敏〕于行/, 'lunyu-2-10', '先行其言，而后从之'],
  ['水', /流〔水〕之为物|观〔水〕|〔水〕之流|〔水〕之为物/, 'mengzi-11-23', '观水有术，必观其澜'],
];

export function wordReference(context: FlowReadingContext): Reference | undefined {
  if (context.surface !== 'quote' || !context.quote.includes(context.word)) return;
  const local = context.before.slice(-12).split(sentenceEnd).pop() + '〔' + context.word + '〕' +
    context.after.slice(0, 12).split(sentenceEnd)[0];
  const match = comparisons.find(([word, pattern]) => word === context.word && pattern.test(local));
  return match ? { sourceId: 'rysxguji-' + match[2], phrase: match[3] } : undefined;
}

// During passive reading there is no clicked position. Only use a sense
// when the whole local expression is present in the last verified quote.
export function* readingReferences(quote: string): Generator<Reference> {
  for (const [word, pattern, id, phrase] of comparisons) {
    for (let at = quote.indexOf(word); at >= 0; at = quote.indexOf(word, at + word.length)) {
      const before = quote.slice(Math.max(0, at - 12), at).split(sentenceEnd).pop()!;
      const after = quote.slice(at + word.length, at + word.length + 12).split(sentenceEnd)[0]!;
      if (pattern.test(before + '〔' + word + '〕' + after)) {
        yield { sourceId: 'rysxguji-' + id, phrase };
        break;
      }
    }
  }
}

const sentenceEnd = /[。！？!?\r\n]/u;
export type WordEvidence = {
  reference?: Reference & { passage: PassageRecord };
  poem?: { word: string; quote: string; offset: number; workId: string };
};

// A second poem has to share both the selected expression and another
// detail in its immediate surroundings. Do not promote an isolated homonym.
function surroundings(text: string, at: number, length: number) {
  const before = text.slice(Math.max(0, at - 14), at).split(sentenceEnd).pop()!;
  const after = text.slice(at + length, at + length + 14).split(sentenceEnd)[0]!;
  return before + after;
}

function poemMatch(text: string, word: string, details: Set<string>) {
  let best = 0;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) {
    const nearby = surroundings(text, at, word.length);
    let score = 0;
    for (const char of details) if (nearby.includes(char)) score++;
    best = Math.max(best, score);
  }
  return best;
}

// Preserve the first six ranks and any already selected literal clues.
// Spend at most one weak slot on a comparison or a missing planned phrase.
export function supportWordSelection(
  selected: PassageRecord[], rows: PassageRecord[], excerpts: Map<string, { text: string }>,
  terms: string[], avoid: string[], { reference, poem }: WordEvidence,
) {
  const text = (row: PassageRecord) => excerpts.get(row.id)?.text || '';
  const chosen = new Set(selected.map(row => row.id));
  const novel = terms.filter(term => /^\p{Script=Han}{4,20}$/u.test(term) && !avoid.some(quote => quote.includes(term)));
  const clues = terms.filter(term => /\p{Script=Han}.*\p{Script=Han}/u.test(term));
  // Ten results all containing a short title such as 大夫 are redundant.
  // Preserve every long phrase and the last occurrence of any short clue.
  const protectedClue = (row: PassageRecord) => clues.some(term => text(row).includes(term) &&
    (term.length >= 4 || !selected.some(other => row !== other && text(other).includes(term))));
  let extra = reference && text(reference.passage).includes(reference.phrase) ? reference.passage : undefined;
  if (extra && chosen.has(extra.id)) return;
  if (poem) {
    if (!/^\p{Script=Han}{2,8}$/u.test(poem.word) || poem.quote.slice(poem.offset, poem.offset + poem.word.length) !== poem.word) return;
    const details = new Set([...surroundings(poem.quote, poem.offset, poem.word.length)].filter(c => /\p{Script=Han}/u.test(c) && !poem.word.includes(c) &&
      !'兮之其以而又亦未不如有無无來来是于於何我君人一二三四五六七八九十'.includes(c)));
    if (!details.size) return;
    let best = 0;
    for (const row of rows) {
      if (!row.work || row.work.workId === poem.workId) continue;
      const score = poemMatch(text(row), poem.word, details);
      if (score > best || (score && score === best && chosen.has(row.id))) {
        best = score;
        extra = row;
      }
    }
    if (!extra || chosen.has(extra.id)) return;
  } else if (!extra) {
    const missing = novel.filter(term => !selected.some(row => text(row).includes(term)));
    if (!missing.length) return;
    extra = rows.find(row => !chosen.has(row.id) && missing.some(term => text(row).includes(term)));
  }
  if (!extra) return;
  if (selected.length >= 12) {
    let slot = selected.length - 1;
    while (slot >= 6 && protectedClue(selected[slot]!)) slot--;
    if (slot < 6) return;
    selected.splice(slot, 1);
  }
  selected.push(extra);
}
