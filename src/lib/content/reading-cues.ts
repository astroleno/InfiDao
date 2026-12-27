import { foldReading, readingText, type ReadingText } from './reading-forms';
import { literalDetail, orderedDetail, readingWords } from './reading-words';
import { poetryImagery, poetryNouns } from './poetry-cues';

// Query vocabulary only. Each row is one idea and several possible expressions
// of it. No title, work identifier or destination is inferred from a cue.
const { concreteTask } = require('../../../shared/content/text.cjs') as {
  concreteTask(text: string): boolean;
};
type Clue = [modern: RegExp, originals: string[]];

const classical: Clue[] = [
  [/理解别人|了解他人|了解别人|知人|识人|看懂别人/u, ['知人', '不知人', '知言']],
  [/没人懂|没人理解|别人不懂我|被误解|被误会|不被(?:人|别人)?理解|未被了解|不被认可|不知我|己知/u, ['不己知', '不我知', '人不知']],
  [/推己|设身处地|换位|取譬|将心比心/u, ['近取譬', '絜矩', '己所不欲']],
  [/帮助他人|支持他人|成全别人|助人|立人|成人之美/u, ['立人', '达人', '成人之美']],
  [/独处|独居|独自一人|一个人时|无人监督|没人(?:看|管)|独自待/u, ['其独', '独处', '独居', '闲居']],
  [/慎独|自律|自我约束|约束自己|戒慎/u, ['慎其独', '慎独', '戒慎', '克己']],
  [/谨慎|谨守|慎重|谨言|慎言|小心翼翼/u, ['谨慎', '慎言', '慎于', '谨于', '讷于']],
  [/隐秘|隐微|幽隐|没人察觉|看不见|细微/u, ['莫见乎隐', '莫显乎微', '所不睹']],
  [/反省|自省|反思自己|自我检讨/u, ['省吾身', '内自省', '反求诸己']],
  [/改错|改正|过失|犯错|错误/u, ['改过', '不贰过', '过则', '过而']],
  [/学习|求学|读书|读了?很多书|做学问|念书|求知|用功|好学/u, ['学而', '为学', '好学', '学者', '学不', '博学']],
  [/思考|动脑|思索|思辨|只想不学|深思/u, ['不思', '思而', '思之', '慎思']],
  [/超越|超过|胜过|强过|胜于|更胜|后来居上|青出于蓝|比\p{Script=Han}{1,5}(?:还|更)(?:好|强|高|厉害)/u, ['胜于', '贤于', '强于', '青于', '寒于']],
  [/专心|专注|集中(?:精神|注意)|一心一意|心无旁骛/u, ['专心', '致志', '用心一', '一心']],
  [/(?:下|学|教)(?:围)?棋|围棋|棋艺|对弈/u, ['学弈', '善弈', '博弈', '弈者', '弈']],
  [/环境|住处|居住|择邻|住在什么地方|周遭|周围的人|身边的?人|交往的?人|朋友圈/u, ['所居', '所立', '择乡', '就士', '择里', '里仁']],
  [/熏陶|熏染|耳濡目染|潜移默化|受到?影响|^影响$|影响(?:人|性格|品行)|近朱者赤|近墨者黑|习染/u, ['所渐', '所染', '习相', '渐之', '习俗']],
  [/积少成多|日积月累|积累|累积|积攒|聚沙成塔|集腋成裘|一点一(?:点|滴)|点滴|积小|积跬步/u, ['不积', '积水', '积土', '积善', '积小', '积久']],
  [/行路|走路|步行|脚步|迈步|小步|一步步|一步一|半步|跬步|走远路|远行/u, ['跬步', '十步', '徒行', '行路', '步行', '千里']],
  [/江河|河流|江海|大江|大河|小溪|溪流|小河|百川|入海|大海/u, ['江河', '江海', '百川', '川流', '小流']],
  [/流水|水流|流动的?水|河水/u, ['流水', '水流', '川上', '川流', '东流']],
  [/时光|时间流逝|岁月|光阴|时间过去|时间过得|一去不返/u, ['逝者', '昼夜', '岁月', '光阴']],
  [/舍弃|取舍|二选一|放弃其中|兼得|两全|不能都要/u, ['取舍', '得兼', '舍之', '舍生']],
  [/性命|生命|舍命|保命|求生/u, ['舍生', '生亦', '求生', '杀身']],
  [/道义|正义|仁义|大义|取义/u, ['取义', '见义', '守义', '思义']],
  [/重任|重担|大任|重大责任/u, ['大任', '重任', '任重']],
  [/苦难|磨炼|磨练|磨砺|困苦|逆境|吃苦|受苦|遭难|艰苦|挫折/u, ['苦其', '劳其', '困于', '艰难']],
  [/(?:站|登|爬)(?:得|到|上)?(?:更|很)?高|高处/u, ['登高', '登山', '登东山']],
  [/(?:看|望)(?:得|向|到)?(?:更|很)?远|向远处看|视野|远眺/u, ['见者远', '博见', '望远', '小天下']],
  [/温习|回顾|复习|旧知识/u, ['温故', '时习', '诵数']],
  [/垂范|以身作则|榜样|带头|先做给/u, ['身正', '正其身', '先行其言']],
  [/命令|号令|政令|发号施令|下令/u, ['不令', '虽令', '出令', '号令']],
  [/领导|君主|君王|君上|明君|统治者|国君|帝王|君臣/u, ['人君', '后克', '人主', '明主', '君为']],
  [/听劝|听取意见|劝谏|纳谏|规谏|进谏|反对意见/u, ['从谏', '纳谏', '谏争', '谏诤']],
  [/木匠|木料|木受绳|墨线|木材/u, ['木从绳', '木受绳', '绳墨']],
  [/安稳|平安|太平|安定|安逸|治世/u, ['安而', '治而', '安其', '宴安']],
  [/警惕|戒备|备患|防患|居安|预防|忧患/u, ['不忘危', '思危', '有备', '未然']],
  [/兴衰|兴亡|存亡|生死存/u, ['不忘亡', '存亡', '兴亡']],
  [/大地|地形|地貌|地势|地的形势|坤卦/u, ['地势', '地道', '坤元']],
  [/包容|负载|承载|容纳|宽厚/u, ['载物', '厚德', '容众', '有容']],
  [/爱人|兼爱|关爱他人|互爱|仁爱/u, ['相爱', '爱人', '视人之', '仁者']],
  [/互利|共同利益|互惠|交利/u, ['交相利', '相利', '利人']],
  [/强弱|弱者|以强凌弱|欺凌/u, ['执弱', '犯弱', '暴寡', '侮贫']],
  [/借道|借路|假道|借路给/u, ['假道', '假途', '假虞']],
  [/相依|相互依靠|屏障|互保|唇齿/u, ['相依', '唇亡', '齿寒', '藩篱']],
  [/堆山|造山|筑山|堆土|土山|垒山|堆成山|积土/u, ['为山', '九仞', '积土']],
  [/风雨|刮风下雨|暴雨/u, ['风雨', '大雨', '疾风']],
  [/土筐|一筐|一篑|一篮|差一点|临门一脚|功亏|功败垂成/u, ['一篑', '功亏', '垂成']],
  [/青色|靛青|青蓝|蓝色|蓝靛/u, ['青', '青色', '青于', '苍']],
  [/染料|染色|染布|染丝|染缸|染成|染出|蓝草|蓼蓝/u, ['染丝', '染于', '所染', '蓝']],
  [/^水$|清水|冷水|水(?=遇冷|变成|结成?|冻)/u, ['水', '清水', '水为', '水性']],
  [/结(?:成|了)?冰|凝成冰|冰块|冰冻|冻成冰|寒冰|^冻结$|^冰$/u, ['冰', '始冰', '冰冻', '坚冰']],
  [/天寒|寒冬|严冬|寒冷|天气(?:变|转)?冷|天冷|冬天|冬季|岁寒/u, ['岁寒', '天寒', '严寒', '冬日', '隆冬']],
  [/松柏|松树|柏树|青松|常青树/u, ['松柏', '青松', '松树', '柏树']],
  [/孩子|小孩|孩童|幼童|儿童|婴儿|小朋友/u, ['孺子', '童子', '赤子', '婴儿', '小儿']],
  [/(?:落|掉|跌|坠|摔)(?:到|进|入|下)?(?:水|深)?井|井里|井中/u, ['入井', '入于井', '井中', '坠井']],
  [/同情|恻隐|不忍(?:心)?|怜悯|于心不忍|心疼/u, ['恻隐', '不忍', '哀怜', '怜之']],
  [/种田|农夫|田地|田间|耕地|耕种|庄稼/u, ['耕田', '田中', '耕者', '耘苗']],
  [/树桩|树墩|木桩|树根/u, ['株', '守株', '触株', '木株']],
  [/放弃耕种|弃耕|不再耕|撂下农具|等兔|守株/u, ['释其耒', '辍耕', '守株']],
  [/秧苗|禾苗|幼苗|作物|生长|长高|长得快/u, ['苗长', '苗之', '草木', '萌芽']],
  [/拔苗|揠苗|催长|帮倒忙|急于求成|急着|求快/u, ['揠之', '助苗', '欲速', '求速']],
  [/耐心|坚持|不放弃|持之以恒/u, ['不舍', '不息', '不已', '不辍']],
  [/刻痕|雕刻|雕琢|刻石|刻木/u, ['锲而', '金石', '琢磨']],
];

const poetic: Clue[] = [
  [/回乡|返乡|家乡|老家|故土|乡愁|故乡|故园|老乡|想家|归心|思乡/u, ['故乡', '故园', '乡关', '归心', '故里', '乡']],
  [/动物|禽兽|鸟兽|飞鸟|归鸟/u, ['鸟飞', '归鸟', '狐死', '飞鸟']],
  [/古道|驿道|驿路|老路|道路|旧道|古路/u, ['古道', '驿路', '长亭', '古路']],
  [/夜雨|雨夜|(?:夜里|夜间|晚上)[^ ]{0,6}雨/u, ['夜雨', '雨夜', '入夜', '听雨']],
  [/相聚|重逢|归期|归日|何时回|什么时候回|回家|归家|回来|归来|晚归|何时能回/u, ['归期', '何当', '重逢', '归来']],
  [/共话|重提|再说起|聊天|长谈/u, ['共话', '却话', '话旧', '对床']],
  [/远客|客愁|异乡|他乡|在外地|离乡|羁旅|漂泊/u, ['为客', '是客', '客愁', '异乡', '异客', '天涯']],
  [/做梦|梦到|梦见|梦里|梦中|梦醒|梦觉|短梦|好梦|入梦|梦境/u, ['梦里', '梦回', '梦觉', '梦中', '梦']],
  [/清晨|早上|早晨|破晓|拂晓|五更|天快亮|天刚亮/u, ['五更', '平明', '晓来', '向晓', '清晨', '晓', '朝']],
  [/春雨|春夜|春天|早春|春来|春风|春日|春季|春景|暮春/u, ['春乃', '春夜', '春雨', '春风', '春光', '春']],
  [/无声|寂静|悄悄|安静|静悄悄/u, ['无声', '寂寂', '人踪灭', '悄然']],
  [/滋润|润泽|浇灌|滋养/u, ['润物', '沾衣', '雨润', '膏雨']],
  [/雨声|风雨|风和雨|下雨|冒雨|雨中|雨点/u, ['穿林', '风雨', '听雨', '雨声']],
  [/夕阳|晚霞|斜晖|斜阳|暮色|天黑|天晚|落日|日落|傍晚|黄昏|日暮/u, ['斜照', '斜阳', '夕阳', '日暮', '落日', '黄昏', '晚来']],
  [/回望|回头|回首|回看|转身|转头/u, ['回首', '回头', '回望', '回看', '回顾']],
  [/沿岸|岸边|河岸|江边|两岸|河边|江两边/u, ['江边', '柳岸', '两岸', '江畔']],
  [/猿啼|猿声|猿猴|猿鸣|猿叫|猴子/u, ['猿声', '猨声', '猿啼', '猿鸣', '猿', '猨']],
  [/小船|小舟|行舟|独舟|孤舟|坐船|乘船|渔船|渔舟|舟快|船快|轻舟|船行|条船|艘船|船上|船里|船只|船顺/u, ['轻舟', '孤舟', '扁舟', '渔舟', '孤帆', '舟', '船']],
  [/高山|群山|山重|叠嶂|重山|看山|山峰|山峦/u, ['重山', '千山', '万山', '青山']],
  [/无言|沉默|说不出|哽咽|泪眼/u, ['无语', '无言', '凝噎', '泪眼']],
  [/对视|相顾|互望|互相望|望着彼此|相看/u, ['相看', '相顾', '相对', '相望']],
  [/残月|月牙|弯月|晓月/u, ['残月', '月钩', '晓月', '月如钩']],
  [/雪地|下(?:起了?|着|了)?雪|大雪|飞雪|雪花|积雪|风雪|雪景|雪中|雪天/u, ['江雪', '暮雪', '飞雪', '白雪', '雪']],
  [/钓鱼|垂钓|独钓|雪钓|打鱼|渔翁|渔夫|钓翁|鱼竿|钓竿|下钩/u, ['独钓', '垂钓', '渔翁', '渔父', '钓']],
  [/人迹|脚印|足迹|无人烟/u, ['人踪', '人迹', '人烟', '行人']],
  [/寻访|访友|问路|打听|探访/u, ['问童', '借问', '问津', '寻访']],
  [/童子|小孩|孩子|小童|儿童|书童/u, ['童子', '儿童', '稚子', '小童']],
  [/采药|草药|采草药|挖药|寻药/u, ['采药', '采芝', '药草']],
  [/湖面|湖水|湖光|西湖/u, ['湖上', '西湖', '湖光', '水光']],
  [/妆容|化妆|淡妆|浓妆|梳妆|梳头|打扮/u, ['浓抹', '淡妆', '妆成', '梳妆']],
  [/晴雨|晴天|放晴|下雨后|雨后|雨停/u, ['晴方', '雨亦', '雨后', '初晴']],
  [/遗嘱|遗言|遗愿|临终|临死/u, ['遗言', '临终', '死去', '死后', '身后']],
  [/国事|故国|收复|统一|失地|河山|山河|中原/u, ['中原', '九州', '山河', '故国']],
  [/兰花|兰草|芳草|香草|蕙兰/u, ['滋兰', '树蕙', '芳草', '兰芷']],
  [/栽培|种植|培植|种养/u, ['九畹', '百亩', '手植', '种树']],
  [/喝(?:点|完|着|了|一杯)?酒|喝一杯|举杯|饮酒|小酌|独酌|把酒|杯酒|美酒|酒杯|酿酒|劝酒/u, ['举杯', '一杯', '饮酒', '把酒', '酒']],
  [/望月|明月|月亮|月光|月色|月下|赏月|月夜/u, ['明月', '月光', '月色', '月明', '婵娟']],
  [/思亲|亲人|兄弟|家人/u, ['兄弟', '思亲', '慈母', '家书']],
  [/重阳|登高|重九|九月初?九|茱萸/u, ['登高', '茱萸', '九日', '重阳']],
  ...poetryImagery,
];

// The detector can occur twice. In “放弃耕种，回去耕种”, for instance,
// the first 耕种 is part of a longer phrase, the second stands on its own.
const poetryDetectors = poetic.map(([pattern, keys]) => [new RegExp(pattern.source, 'gu'), keys] as const);
const detectors = classical.map(([pattern, keys]) => [new RegExp(pattern.source, 'gu'), keys] as const);
function coreIdeas(text: string) {
  const matches = detectors.flatMap(([pattern, keys]) =>
    Array.from(text.matchAll(pattern), match => ({ start: match.index, end: match.index + match[0].length, keys })));
  matches.sort((a, b) => a.start - b.start || b.end - a.end);
  const ideas: string[][] = [], words: string[][] = [];
  let end = 0;
  for (const match of matches) {
    if (match.start < end) continue;
    if (match.start > end) words.push(...readingWords(text.slice(end, match.start)));
    ideas.push(match.keys);
    end = match.end;
  }
  if (end < text.length) words.push(...readingWords(text.slice(end)));
  return { ideas, words };
}

export interface CoreReadingPlan {
  groups: string[][];
  // Bit i marks a group grounded in an explicit search term. The remaining
  // groups came from the supplementary focus and cannot match by themselves.
  plannedMask: number;
}

const boundedTerms = (terms: string[]) => terms.slice(0, 8).map(term => term.slice(0, 40));

// Keep a request to set something aside out of supplementary evidence.
// Content-level negation (不忍、不可兼得) is itself a useful clue.
export function recallFocus(focus: string) {
  return foldReading(focus.slice(0, 240))
    .replace(/不是(?:(?!而是)[^。！？!?；;\n]){1,80}而是/gu, ' ')
    .replace(/(?:排除|撇开|跳过|暂且不论|避开|不(?:想|要|用|必|再)?(?:讨论|探讨|谈论|谈|讲|提及|涉及|考虑|关注|分析|举例|引用))(?:(?!而是|改谈|改为|只看|只谈|只关心|只关注)[^，。,！？!?；;\n])*/gu, ' ');
}

export function coreReadingPlan(terms: string[], focus: string, frequency?: (glyph: string) => number): CoreReadingPlan {
  const bounded = boundedTerms(terms), angle = recallFocus(focus);
  if (concreteTask([...bounded, angle].join(' '))) return { groups: [], plannedMask: 0 };
  const groups = new Set<string[]>(), families = new Set<string[]>(), details: string[][] = [];
  for (const value of bounded) {
    const term = foldReading(value.normalize('NFKC').trim());
    const parts = term.split(/以及|还有|或者|和(?!谐|睦|平)|[、，,与跟\s]+/u);
    for (const part of parts.length <= 4 && parts.every(Boolean) ? parts : [term]) {
      const { ideas, words } = coreIdeas(part);
      for (const keys of ideas) groups.add(keys);
      for (const keys of words) families.add(keys);
      if (ideas.length || words.length) continue;
      const literal = literalDetail(part);
      if (literal) details.push(literal);
    }
  }
  // Keep the original high-confidence plan and focus cues ahead of broader
  // word families. Literal fallbacks must never push out a known comparison.
  const selected: string[][] = [];
  let plannedMask = 0;
  const add = (keys: string[], planned: boolean, literal = false) => {
    const duplicate = selected.findIndex(group => group.some(key => keys.includes(key)));
    if (duplicate >= 0) {
      if (planned) plannedMask |= 1 << duplicate;
      return;
    }
    if (selected.length >= 4) return;
    if (literal && selected.some(group => group.some(key => keys.some(alias =>
      key.includes(alias) || alias.includes(key))))) return;
    if (planned) plannedMask |= 1 << selected.length;
    selected.push(keys);
  };
  for (const keys of groups) add(keys, true);
  const extra = angle && (groups.size || families.size) && selected.length < 4
    ? coreIdeas(angle) : undefined;
  if (groups.size) for (const keys of extra?.ideas ?? []) add(keys, false);
  for (const keys of families) add(keys, true);
  if (!groups.size) for (const keys of extra?.ideas ?? []) add(keys, false);
  for (const keys of extra?.words ?? []) add(keys, false);
  // One rare component of an unfamiliar modern compound can corroborate
  // an existing idea. A pair of fragments cannot make a comparison.
  let expanded = false;
  for (const keys of details) {
    const before = selected.length;
    add(keys, true, true);
    const word = keys[0]!;
    if (!frequency || expanded || selected.length === before || !(groups.size || families.size) ||
        keys.length !== 1 || word.length < 2 || orderedDetail(word)) continue;
    const parts = [...new Set(word)].filter(glyph => {
      const df = frequency(glyph);
      return df > 0 && df <= 100 && !selected.slice(0, -1).some(group => group.some(k => k.includes(glyph)));
    });
    if (parts.length) {
      selected[selected.length - 1] = [...keys, ...parts];
      expanded = true;
    }
  }
  if (selected.length < 2) return { groups: [], plannedMask: 0 };
  return { groups: selected, plannedMask };
}

export function readingCues(terms: string[], focus: string, pack: 'core' | 'poetry') {
  if (pack === 'core') {
    // Legacy array consumers don't carry a mask. Keep one focus group so
    // any matching pair still has a planned term, even after a deep copy.
    const { groups, plannedMask } = coreReadingPlan(terms, focus);
    const firstExtra = groups.findIndex((_, i) => !(plannedMask & (1 << i)));
    return groups.filter((_, i) => i === firstExtra || (plannedMask & (1 << i)));
  }
  const bounded = boundedTerms(terms).map(recallFocus);
  // The poetry store caches FTS expressions, so its clues must remain
  // dictionary expressions only, never snippets from the reader.
  const planned = poetryNouns(bounded.join(' ')), text = planned + ' ' + recallFocus(focus);
  const clues = poetryDetectors.flatMap(([pattern, keys]) =>
    Array.from(text.matchAll(pattern), match => ({ start: match.index, end: match.index + match[0].length, keys })))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const groups: string[][] = [], additional: string[][] = [];
  let last = 0;
  for (const clue of clues) {
    if (clue.start < last) continue;
    if (!groups.length && clue.start >= planned.length) return [];
    // Give each planned term a chance before spending the remaining
    // slots on secondary images from a longer description.
    const newTerm = !last || text.slice(last, clue.start).includes(' ');
    last = clue.end;
    if (groups.includes(clue.keys) || additional.includes(clue.keys)) continue;
    if (clue.start >= planned.length) {
      // Keep every possible pair anchored in the plan.
      additional.push(clue.keys);
      break;
    }
    if (newTerm) groups.push(clue.keys);
    else additional.push(clue.keys);
    if (groups.length === 4) break;
  }
  const selected = [...groups, ...additional].slice(0, 4);
  return selected.length >= 2 ? selected : [];
}

interface CueMatch { strength: number; start: number; end: number; weak?: true }

// Four query groups give at most 16 subsets. Prefer more independent ideas,
// then the earlier planned groups, as in the original strength score.
const shortEvidence = 16;
const strengths = Array.from({ length: shortEvidence }, (_, mask) => {
  const count = mask.toString(2).replace(/0/g, '').length;
  return count < 2 ? 0 : count * 10 - (31 - Math.clz32(mask));
});

export function cueMatch(source: string | ReadingText, plan: string[][] | CoreReadingPlan): CueMatch | undefined {
  const groups = Array.isArray(plan) ? plan : plan.groups;
  const required = Array.isArray(plan) ? shortEvidence - 1 : plan.plannedMask;
  if (groups.length < 2) return;
  const { original, text, offsets } = typeof source === 'string' ? readingText(source) : source;
  const hits: { start: number; end: number; bit: number }[] = [];
  const seen = new Set<string>();
  let matched = 0;
  for (const [group, keys] of groups.slice(0, 4).entries()) {
    const bit = 1 << group;
    for (const key of keys) {
      const folded = foldReading(key);
      if (!folded || seen.has(folded)) continue;
      seen.add(folded);
      const weak = /^.$/u.test(folded);
      const teacher = keys.includes('吾师') && keys.includes('为师');
      for (let i = text.indexOf(folded); i >= 0; i = text.indexOf(folded, i + 1)) {
        if (teacher) {
          // 师 is also a military unit. Require a local teaching context
          // when the sentence counts or deploys troops.
          const nearby = text.slice(Math.max(0, i - 12), i + folded.length + 12);
          // 教 by itself also denotes military drill or ritual instruction.
          if (/[军兵旅卒战戎征伍]/u.test(nearby) && !/学|诲|弟子|受业|授业|教我|教人|教之|师友/u.test(nearby)) continue;
        }
        hits.push({ start: offsets?.[i] ?? i, end: offsets?.[i + folded.length] ?? i + folded.length,
          bit: weak ? bit | shortEvidence : bit });
        matched |= bit;
      }
    }
  }
  if (!strengths[matched] || !(matched & required)) return;

  // For each subset keep the latest possible start up to each end point.
  // A greedy first occurrence can hide a shorter, non-overlapping choice.
  hits.sort((a, b) => a.end - b.end);
  const states: number[][] = [[]];
  let best: CueMatch | undefined;
  for (const { start, end, bit } of hits) {
    const next = states.at(-1)!.slice();
    next[bit] = Math.max(next[bit] ?? -1, start);
    let before = states.length - 1;
    while (before > 0 && hits[before - 1]!.end > start) before--;
    const prior = states[before]!;
    for (let mask = 1; mask < prior.length; mask++) {
      const left = prior[mask];
      if (left === undefined || (mask & bit & ~shortEvidence) || end - left > 64) continue;
      const union = mask | bit, strength = strengths[union & ~shortEvidence]!;
      // A lone glyph (e.g. 鱼) only helps in the same short phrase.
      // Keep these states separate so a longer explicit key still has 64 units.
      const weak = Boolean(union & shortEvidence);
      if (weak && (end - left > 12 || /[。！？!?]/u.test(original.slice(left, end)))) continue;
      if ((next[union] ?? -1) >= left) continue;
      next[union] = left;
      if (!(union & required)) continue;
      if (best && strength < best.strength) continue;
      if (best && strength === best.strength) {
        if (weak !== !!best.weak ? weak : end - left >= best.end - best.start) continue;
      }
      best = { strength, start: left, end };
      if (weak) best.weak = true;
    }
    states.push(next);
  }
  return best;
}

export function cueStrength(text: string, plan: string[][] | CoreReadingPlan) {
  return cueMatch(text, plan)?.strength ?? 0;
}
