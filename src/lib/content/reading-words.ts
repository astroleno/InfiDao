import { readingActions } from './reading-actions';

// Use the same stop words as the lexical index. A source name or metadata
// match cannot serve as the extra literal detail in the body.
const spec = require('../search/local-embedding-spec.json') as {
  sourceAnchors: { source: string }[];
  stopTerms: string[];
};
const ignoredDetails = new Set([...spec.stopTerms, ...spec.sourceAnchors.map(anchor => anchor.source)]);

// Split a modern description into independently checkable roles, actions and
// objects. A family is reusable with any other family. Do not expand a whole
// story or a topic into its associated cast, imagery or moral.
const vocabulary: [modern: string, classical: string][] = [
  ['朋友 老友 好友 同伴 伙伴 友人 交友 友谊 友情 交朋友', '朋友 有朋 友人 问友 友'],
  ['父母 双亲 爸妈 爸爸妈妈 父母亲 家长', '父母 二亲 事亲 双亲'],
  ['孝心 孝顺 孝道 孝悌 尽孝', '问孝 孝弟 孝悌 孝者 孝'],
  ['老人 老者 长辈 老年人 长者 年长的人', '老人 老者 长者 长老'],
  ['兄弟 兄弟姐妹 手足 兄妹', '兄弟 昆弟 手足'],
  ['老师 师长 教师 师傅 师父', '为师 吾师 师者 师'],
  ['百姓 老百姓 人民 平民 民众 民心 民意 民生 国人', '百姓 庶民 万民 民心 民为 民'],
  ['治理 管理国家 政治 治国 执政 政务 治理国家 为政', '为政 治国 治民 仁政 王政 以政'],
  ['品德 德行 美德 道德 德治 德政 德性', '德行 明德 有德 以德 之德'],
  ['惩罚 刑罚 处罚 责罚 刑法 受罚 惩处', '刑罚 以刑 刑 罚'],
  ['奖励 奖赏 赏赐', '赏赐 行赏 赏'],
  ['礼节 礼仪 礼法 礼数 礼貌 礼制 礼教', '礼仪 礼义 以礼 非礼 有礼 礼'],
  ['粮食 粮草 粮食储备 粮食供应 食物 饭食 吃饭 粮饷', '五谷 粮食 谷粟 粮 食'],
  ['军队 军备 兵力 军事 兵马 武力', '三军 兵革 甲兵 兵'],
  ['说话 讲话 发言 言语 言辞 言论 开口 说的话 语言', '言语 言辞 其言 于言 言'],
  ['行动 行为 行事 实践 做事 实干 举动 举止 付诸行动', '所行 于行 其行 行事 躬行 先行'],
  ['劝告 劝说 劝阻 忠告 提意见 规劝 直言 相劝 婉劝 委婉劝告', '忠告 规谏 几谏 谏'],
  ['提问 发问 询问 请教 问问题', '善问 待问 以问 问之'],
  ['回答 答复 应答 回应 作答 答疑', '对曰 答曰 应之 待问 答之'],
  ['信任 互信 相信 守信 诚信 信用 信誉 信守诺言 说话算数 说话算话 讲信用 守信用', '有信 忠信 信之 民信 无信 不信'],
  ['批评 指责 责备 责怪 埋怨 责难', '责人 责己 责之 非我'],
  ['尊重 敬爱 敬重 尊敬 恭敬 礼敬 孝敬', '敬人 敬之 恭敬 不敬 敬'],
  ['养活 赡养 奉养 供养 孝养 抚养', '能养 养亲 养之 养'],
  ['报答 回报 报偿 报复 报恩 偿还', '报之 以报 报'],
  ['怨恨 仇恨 仇怨 恩怨 怨言 不满 嫌隙', '怨恨 怨之 怨'],
  ['生气 恼怒 恼火 动怒 发怒 发脾气 怒气', '不愠 不怒 愠 怒'],
  ['正直 坦率 直率 耿直 直言不讳', '直者 举直 友直 以直 直'],
  ['是非 对错 明辨是非', '是非 是之 非之'],
  ['天性 本性 人性 本心 生性 天生 禀性', '人性 天性 之性 性'],
  ['志向 志气 意志 心志 志愿 抱负 气节', '立志 其志 心志 志于 夺志 志'],
  ['威胁 强权 威逼 威势 威压', '威武 威势 以威 威'],
  ['富有 财富 富贵 荣华富贵 富裕', '富贵 富者 富而 富'],
  ['善良 善意 善行 行善 好事 做好事 善心', '为善 善者 性善 之善 不善'],
  ['习惯 习俗 习气 风俗 后天习惯 风气', '风俗 习俗 习相 所习 习'],
  ['感情 情感 喜怒 情绪 情绪变化 喜怒哀乐', '喜怒 哀乐 人情 之情'],
  ['节制 分寸 节度 限度 适度 有度 克制 过度', '中节 有节 节之 无节 不及'],
  ['羞耻 羞愧 惭愧 羞耻心 知耻 羞恶', '有耻 无耻 羞恶 知耻 耻'],
  ['利益 私利 好处 眼前利益 小利 利益得失', '见利 小利 其利 利人 私利'],
  ['安贫 清贫 贫穷 贫困 穷困 穷人 贫贱', '贫穷 贫贱 贫而 贫者 贫'],
  ['快乐 开心 高兴 欢乐 喜悦 乐趣 幸福 欢喜', '其乐 同乐 乐之 乐乎 乐'],
  ['四季 时节 季节 节令 按时 适时 合时 农时', '四时 以时 农时 其时 时节'],
  ['斧子 斧头 斧钺 斧斤', '斧斤 斧钺 斧'],
  ['树林 森林 树林里 山林 林木 林子', '山林 林木 林'],
  ['飞鸟 小鸟 鸟儿 鸟类 禽鸟 群鸟', '飞鸟 鸟兽 鸟'],
  ['动物 禽兽 野兽 鸟兽 走兽', '禽兽 鸟兽 百兽'],
  ['声音 响声 歌声 声响 叫声', '声音 其声 之声 声'],
  ['河边 水边 岸边 河岸 水岸 河畔 江边', '水滨 水湄 水涘 川上 河之 河干'],
  ['芦苇 芦苇丛 芦花 苇草', '蒹葭 芦苇 苇'],
  ['露水 白露 晨露 朝露', '白露 朝露 零露 露'],
  ['日夜 白天黑夜 昼夜 日夜不停 不停歇', '昼夜 日夜 夙夜 不息'],
  ['星星 北极星 星辰 群星', '北辰 众星 星辰 星'],
  ['快马 骏马 良马 千里马', '骐骥 良马 骏马 骥'],
  ['慢马 劣马 瘦马 驽马 笨马', '驽马 驽'],
  ['跳跃 一跳 跳起来 跃起', '一跃 跃 跳'],
  ['弓箭 箭矢', '弓矢 弓箭 弓'],
  ['渔网 鱼网 网眼 密网 捕捞 捕鱼 打鱼', '数罟 网罟 渔 罟'],
  ['工具 器具 用具 器械', '器用 利器 其器 器'],
  ['锋利 磨利 磨刀 磨快 磨锋利 打磨', '砺 磨 利其'],
  ...readingActions,
];

const families = new Map<string, string[]>();
for (const [words, forms] of vocabulary) {
  const keys = forms.split(' ');
  for (const word of words.split(' ')) families.set(word, keys);
}

// Productive compounds. For example, the same call or flight can belong to
// a bird, a crane or a goose. The entire compound remains *one* cue.
const objects: Record<string, string> = {
  树木: '木', 树: '木', 木头: '木', 木材: '木', 钟声: '钟', 大钟: '钟', 小鸟: '鸟', 鸟儿: '鸟',
  仙鹤: '鹤', 白鹤: '鹤', 大雁: '雁', 野兔: '兔', 兔子: '兔', 马匹: '马', 马儿: '马',
  鱼儿: '鱼', 小鱼: '鱼', 牛羊: '牛羊', 水牛: '牛', 小鹿: '鹿', 斧头: '斧', 小船: '舟',
};
const verbs: Record<string, string> = {
  砍: '伐', 砍伐: '伐', 砍倒: '伐', 伐: '伐', 种: '植 树', 种植: '植 树', 敲: '撞 叩 击', 敲打: '撞 叩 击',
  敲响: '撞 击', 击打: '击', 牵: '牵', 牵着: '牵', 追: '逐', 追赶: '逐', 骑: '乘 骑', 驾驶: '御 乘',
  射: '射', 射杀: '射', 杀: '杀', 宰杀: '杀', 吃: '食', 喝: '饮', 喂养: '养', 攀爬: '登 缘',
};
const motions: Record<string, string> = {
  鸣叫: '鸣', 叫: '鸣', 叫声: '鸣', 啼叫: '鸣 啼', 啼: '鸣 啼', 歌唱: '鸣', 飞翔: '飞', 飞走: '飞', 起飞: '飞',
  奔跑: '走 奔', 跑: '走 奔', 跳跃: '跃', 跳: '跃', 吹: '吹', 落下: '落', 凋谢: '凋 落',
};
const concreteGlyph = /^[鱼兔马鸟鹿牛羊鸡犬狗猪虎狼狐雁燕雀鹤鹊龙凤蛇虫蝶蝉蚕蜂竹梅松柏柳兰桃李禾稻粟麦草花木树山川河江海泉井水冰风雨雷雪霜云月星舟船车弓箭剑矛盾玉石金火土沙丝布麻酒钟鼓斧]$/u;
const object = (word: string) => objects[word] ?? (concreteGlyph.test(word) ? word : undefined);

function compound(term: string) {
  // A substitution is one event, even when its two objects are explicit.
  // Either may be resumed by a pronoun in the original.
  const exchange = /^(?:用|拿|以)?(.{1,2}?)(?:换掉|换取|代替|替代|换|代)(.{1,2})$/u.exec(term);
  if (exchange) {
    const first = object(exchange[1]!), second = object(exchange[2]!);
    if (first && second && first !== second) return ['易', '代', '贸'].flatMap(v => [first + v, v + second]);
  }
  for (let i = 1; i <= 3 && i < term.length; i++) {
    const left = term.slice(0, i), right = term.slice(i);
    const verb = verbs[left], motion = motions[right];
    const subject = object(left), target = object(right);
    if (verb && target) return verb.split(' ').map(v => v + target);
    if (motion && subject) return motion.split(' ').map(v => subject + v);
  }
  return undefined;
}

const negation = /^(?:没有|缺乏|不值得|不讲|不肯|不再|不知|不懂|并不|绝不|不愿|不能|不想|不要|别去|无法|不|没|未曾|从未)/u;

// A loose bag of glyphs would discard the polarity or reverse the
// participants. These expressions still go through the ordered matcher.
export function orderedDetail(term: string) {
  return negation.test(term) || /^(?:用|拿|以)?.{1,2}(?:换掉|换取|代替|替代|换|代).{1,2}$/u.test(term);
}

function wordFamily(phrase: string) {
  if (!/^\p{Script=Han}{2,9}$/u.test(phrase)) return;
  const exact = families.get(phrase);
  if (exact) return exact;
  // Grammatical particles may interrupt a collocation (小鸟在叫,
  // 敲响了大钟). Drop one only if the remaining words form a known unit.
  // Strip polarity first so the 得 in 不值得 stays part of the negation.
  const positive = phrase.replace(negation, '');
  const reduced = positive.replace(/(?<=\p{Script=Han})(?:应该|正在|要|着|了|在|得)(?=\p{Script=Han})/u, '');
  if (positive !== phrase) {
    // An empty family consumes the negated phrase, preventing the tokenizer
    // from retrying the positive noun on its own.
    return (families.get(positive) ?? families.get(reduced))?.filter(key => /^[不无未弗]/u.test(key));
  }
  return families.get(reduced) ?? compound(reduced);
}

// Match only whole words or adjacent words. A character inside 水果 or
// 兔子灯 must not turn into a separate clue just because it looks familiar.
let segmenter: Intl.Segmenter | undefined;
export function readingWords(text: string) {
  if (text.length < 2) return [];
  const exact = wordFamily(text);
  if (exact) return exact.length ? [exact] : [];
  // Every family is at least two characters. A shorter segment of this
  // word cannot match if the whole word already missed.
  if (text.length === 2) return [];
  segmenter ??= new Intl.Segmenter('zh-Hans', { granularity: 'word' });
  const tokens = Array.from(segmenter.segment(text), part => part.segment);
  const result: string[][] = [];
  for (let i = 0; i < tokens.length; i++) {
    for (let end = Math.min(i + 4, tokens.length); end > i; end--) {
      const phrase = tokens.slice(i, end).join('');
      const family = wordFamily(phrase);
      if (family) {
        if (family.length) result.push(family);
        i = end - 1;
        break;
      }
    }
  }
  return result;
}

export function literalDetail(value: string) {
  const noun = value.replace(/^[一两几数二三四五六七八九十][条只匹头棵株朵片把支座艘颗块根对群]/u, '')
    .replace(/^([红白黑青黄绿赤朱蓝])色的?(\p{Script=Han}{1,3})$/u, '$1$2');
  if (!/^\p{Script=Han}{1,6}$/u.test(noun) || ignoredDetails.has(noun)) return;
  const stem = noun.replace(/[子儿]$/u, '');
  if (concreteGlyph.test(stem)) return [stem];
  if (/^[红白黑青黄绿赤朱蓝].$/u.test(stem) && concreteGlyph.test(stem.slice(1))) return [stem];
  if (objects[noun]) return [noun, objects[noun]];
  if (noun.length < 2 || /什么|怎么|如何|为什么|心情|情绪|古诗|古文|原文|句子|出处|意思|自己|别人|一个|东西|时间/u.test(noun)) return;
  const short = noun.replace(/^(\p{Script=Han}{2,4})[树鸟花]$/u, '$1');
  return short === noun ? [noun] : [noun, short];
}
