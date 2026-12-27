// Query vocabulary only. Each row is one idea and several possible expressions
// of it. No title, work identifier or destination is inferred from a cue.
const { normalize } = require('../../../shared/content/text.cjs') as { normalize(text: string): string };
type Clue = [modern: RegExp, originals: string[]];

const classical: Clue[] = [
  [/理解别人|了解他人|了解别人|知人|识人|看懂别人/u, ['知人', '不知人', '知言']],
  [/没人懂|不被理解|未被了解|不被认可|不愠|不知我|己知/u, ['不己知', '不我知', '人不知']],
  [/推己|设身处地|换位|取譬|将心比心/u, ['近取譬', '絜矩', '己所不欲']],
  [/帮助他人|支持他人|成全别人|助人|立人|成人之美/u, ['立人', '达人', '成人之美']],
  [/独处|独自一人|一个人时|无人监督|没人看|慎独/u, ['慎其独', '慎独', '闲居']],
  [/隐秘|隐微|幽隐|没人察觉|看不见|细微/u, ['莫见乎隐', '莫显乎微', '所不睹']],
  [/反省|自省|反思自己|自我检讨/u, ['省吾身', '内自省', '反求诸己']],
  [/改错|改正|过失|犯错|错误/u, ['改过', '不贰过', '过则', '过而']],
  [/学习|求学|读书/u, ['学而', '为学', '好学', '学者']],
  [/思考|动脑|思索|思辨|只想不学/u, ['不思', '思而', '思之', '慎思']],
  [/性命|生命|舍命|保命|求生/u, ['舍生', '生亦', '求生', '杀身']],
  [/道义|正义|仁义|大义|取义/u, ['取义', '见义', '守义']],
  [/重任|重担|大任|重大责任/u, ['大任', '重任', '任重']],
  [/苦难|磨炼|磨练|磨砺|困苦|逆境|吃苦/u, ['苦其', '劳其', '困于', '困於', '艰难']],
  [/站得高|登高|高处|登上高处/u, ['登高', '登山', '登东山']],
  [/看得远|看得更远|视野|远眺|望远/u, ['见者远', '博见', '望远', '小天下']],
  [/温习|回顾|复习|旧知识/u, ['温故', '时习', '诵数']],
  [/垂范|以身作则|榜样|带头|先做给/u, ['身正', '正其身', '先行其言']],
  [/命令|号令|政令|发号施令|下令/u, ['不令', '虽令', '出令', '号令']],
  [/领导|君主|君王|君上|明君|统治者/u, ['人君', '后克', '人主', '明主']],
  [/听劝|听取意见|劝谏|纳谏|规谏|进谏|反对意见/u, ['从谏', '纳谏', '谏争', '谏诤']],
  [/木匠|木料|木受绳|墨线|木材/u, ['木从绳', '木受绳', '绳墨']],
  [/安稳|平安|太平|安定|安逸|治世/u, ['安而', '治而', '安其', '宴安']],
  [/警惕|戒备|备患|防患|居安|预防|忧患/u, ['不忘危', '思危', '有备', '未然']],
  [/兴衰|兴亡|存亡|生死存/u, ['不忘亡', '存亡', '兴亡']],
  [/大地|地形|地貌|地势|地的形势|坤卦/u, ['地势', '地道', '坤元']],
  [/包容|负载|承载|容纳|宽厚/u, ['载物', '厚德', '容众', '有容']],
  [/爱人|兼爱|关爱他人|互爱/u, ['相爱', '爱人', '视人之']],
  [/互利|共同利益|互惠|交利/u, ['交相利', '相利', '利人']],
  [/强弱|弱者|以强凌弱|欺凌/u, ['执弱', '犯弱', '暴寡', '侮贫']],
  [/借道|借路|假道|借路给/u, ['假道', '假途', '假虞']],
  [/相依|相互依靠|屏障|互保|唇齿/u, ['相依', '唇亡', '齿寒', '藩篱']],
  [/堆山|造山|筑山|堆土|土山|垒山/u, ['为山', '九仞', '积土']],
  [/风雨|刮风下雨|暴雨/u, ['风雨', '大雨', '疾风']],
  [/土筐|最后一筐|一篮|差一点|临门一脚|功亏|功败垂成/u, ['一篑', '功亏', '垂成']],
  [/种田|农夫|田地|田间|耕地|耕种|庄稼/u, ['耕田', '田中', '耕者', '耘苗']],
  [/放弃耕种|弃耕|不再耕|撂下农具|等兔|守株/u, ['释其耒', '辍耕', '守株']],
  [/秧苗|禾苗|幼苗|作物|生长|长高|长得快/u, ['苗长', '苗之', '草木', '萌芽']],
  [/拔苗|揠苗|催长|帮倒忙|急于求成|急着|求快/u, ['揠之', '助苗', '欲速', '求速']],
  [/耐心|坚持|不放弃|持之以恒/u, ['不舍', '不息', '不已', '不辍']],
  [/刻痕|雕刻|雕琢|刻石|刻木/u, ['锲而', '金石', '琢磨']],
];

const poetic: Clue[] = [
  [/回乡|家乡|故土|乡愁|故乡|想家|归心/u, ['故乡', '故园', '乡关', '归心']],
  [/动物|禽兽|鸟兽|飞鸟|归鸟/u, ['鸟飞', '归鸟', '狐死', '飞鸟']],
  [/古道|驿道|驿路|老路|道路/u, ['古道', '驿路', '长亭', '古路']],
  [/夜雨|雨夜|(?:夜里|夜间|晚上)[^ ]{0,6}雨/u, ['夜雨', '雨夜', '入夜', '听雨']],
  [/相聚|重逢|归期|归日|何时回|回家|何时能回/u, ['归期', '何当', '重逢', '归来']],
  [/共话|重提|再说起|聊天|长谈/u, ['共话', '却话', '话旧', '对床']],
  [/远客|客愁|异乡|离乡|羁旅|在外漂泊/u, ['为客', '是客', '客愁', '天涯']],
  [/做梦|梦中|梦醒|梦觉|短梦|入梦/u, ['梦里', '梦回', '梦觉', '梦中']],
  [/清晨|破晓|拂晓|五更|天快亮/u, ['五更', '平明', '晓来', '向晓']],
  [/春雨|春夜|春天|早春|春来/u, ['春乃', '春夜', '春雨', '春风']],
  [/无声|寂静|悄悄|安静|静悄悄/u, ['无声', '寂寂', '人踪灭', '悄然']],
  [/滋润|润泽|浇灌|滋养/u, ['润物', '沾衣', '雨润', '膏雨']],
  [/雨声|风雨|下雨|冒雨|雨中/u, ['穿林', '风雨', '听雨', '雨声']],
  [/夕阳|晚霞|斜晖|落日|傍晚|黄昏/u, ['斜照', '夕阳', '日暮', '落日']],
  [/回望|回头|回首|回看/u, ['回首', '回头', '回望', '回看']],
  [/沿岸|岸边|河岸|江边|两岸/u, ['江边', '柳岸', '两岸', '江畔']],
  [/猿啼|猿声|猿猴|猿鸣/u, ['猿声', '猨声', '猿啼', '猿鸣']],
  [/小船|行舟|独舟|渔船|舟快|船快|轻舟|船行/u, ['轻舟', '孤舟', '扁舟', '渔舟']],
  [/高山|群山|山重|叠嶂|重山/u, ['重山', '千山', '万山', '青山']],
  [/无言|沉默|说不出|哽咽|泪眼/u, ['无语', '无言', '凝噎', '泪眼']],
  [/对视|相顾|互望|望着彼此|相看/u, ['相看', '相顾', '相对', '相望']],
  [/残月|月牙|弯月|晓月/u, ['残月', '月钩', '晓月', '月如钩']],
  [/雪地|下雪|积雪|风雪|雪景|雪中|雪天/u, ['江雪', '暮雪', '飞雪', '白雪']],
  [/钓鱼|垂钓|独钓|雪钓|渔翁|钓翁/u, ['独钓', '垂钓', '蓑笠', '渔翁']],
  [/人迹|脚印|足迹|无人烟/u, ['人踪', '人迹', '人烟', '行人']],
  [/寻访|访友|问路|打听|探访/u, ['问童', '借问', '问津', '寻访']],
  [/童子|小孩|孩子|小童|书童/u, ['童子', '儿童', '稚子', '小童']],
  [/采药|草药|采草药/u, ['采药', '采芝', '药草']],
  [/湖面|湖水|湖光|西湖/u, ['湖上', '西湖', '湖光', '水光']],
  [/妆容|化妆|淡妆|浓妆|梳妆/u, ['浓抹', '淡妆', '妆成', '梳妆']],
  [/晴雨|晴天|放晴|雨后/u, ['晴方', '雨亦', '雨后', '初晴']],
  [/遗嘱|遗言|家祭|祭告|祭拜/u, ['家祭', '告乃', '祭我', '祭祀']],
  [/国事|故国|收复|统一|失地|河山|山河/u, ['中原', '九州', '山河', '故国']],
  [/兰花|兰草|芳草|香草|蕙兰/u, ['滋兰', '树蕙', '芳草', '兰芷']],
  [/栽培|种植|培植|种养/u, ['九畹', '百亩', '手植', '种树']],
  [/喝酒|举杯|饮酒|小酌/u, ['举杯', '一杯', '饮酒', '把酒']],
  [/望月|明月|月亮|月光/u, ['明月', '月光', '月色', '月明']],
  [/思亲|亲人|兄弟|家人/u, ['兄弟', '思亲', '慈母', '家书']],
  [/重阳|登高|重九/u, ['登高', '茱萸', '九日', '重阳']],
];

export function readingCues(terms: string[], focus: string, pack: 'core' | 'poetry') {
  const planned = normalize(terms.slice(0, 8).join(' ')), text = planned + ' ' + normalize(focus.slice(0, 240));
  const clues = (pack === 'core' ? classical : poetic).flatMap(([pattern, keys]) => {
    const match = pattern.exec(text);
    return match ? [{ start: match.index, end: match.index + match[0].length, keys }] : [];
  }).sort((a, b) => a.start - b.start || b.end - a.end);
  const groups: string[][] = [];
  let last = 0;
  for (const clue of clues) {
    if (clue.start < last) continue;
    if (!groups.length && clue.start >= planned.length) return [];
    groups.push(clue.keys);
    last = clue.end;
    if (groups.length === 4) break;
  }
  return groups.length >= 2 ? groups : [];
}

// Require two different ideas close together in the original as well.
// Two aliases for one idea, or two readings of the same glyph, count once.
export function cueStrength(text: string, groups: string[][]) {
  if (groups.length < 2) return 0;
  // A motif can recur closer to a different image later in the same text.
  // Check every occurrence, but only compare within the 64-unit window.
  const hits: { start: number; end: number; group: number }[] = [];
  for (const [group, keys] of groups.entries()) {
    for (const key of keys) {
      if (!key) continue;
      for (let start = text.indexOf(key); start >= 0; start = text.indexOf(key, start + 1)) {
        hits.push({ start, end: start + key.length, group });
      }
    }
  }
  hits.sort((a, b) => a.start - b.start || a.end - b.end);
  let best = 0;
  for (const [i, first] of hits.entries()) {
    let end = first.end;
    const seen = new Set([first.group]);
    for (let j = i + 1; j < hits.length; j++) {
      const hit = hits[j]!;
      if (hit.start >= first.start + 64) break;
      if (hit.start < end || hit.end - first.start > 64 || seen.has(hit.group)) continue;
      seen.add(hit.group);
      end = hit.end;
    }
    // Earlier groups come from planned terms before the broader focus.
    if (seen.size === groups.length) return seen.size * 10 - (groups.length - 1);
    if (seen.size >= 2) best = Math.max(best, seen.size * 10 - Math.max(...seen));
  }
  return best;
}
