import type { EnMeta, JaMeta, KoMeta, Lang, VocabItem } from '../types/vocab';

export interface LangConfig {
  code: Lang;
  shortLabel: string;
  zhName: string;
  nativeName: string;
  bcp47: 'ja-JP' | 'en-US' | 'ko-KR';
  htmlLang: 'ja' | 'en' | 'ko';
  fontClass: string;
  accentVar: string;
  softVar: string;
  borderVar: string;
  termPlaceholder: string;
  meaningPlaceholder: string;
  sentencePlaceholder: string;
}

export const LANG_ORDER: readonly Lang[] = ['ja', 'en', 'ko'] as const;

export const LANG_CONFIG: Record<Lang, LangConfig> = {
  ja: {
    code: 'ja',
    shortLabel: '日',
    zhName: '日语',
    nativeName: '日本語',
    bcp47: 'ja-JP',
    htmlLang: 'ja',
    fontClass: 'font-ja',
    accentVar: 'var(--ja-accent)',
    softVar: 'var(--ja-soft)',
    borderVar: 'var(--ja-border)',
    termPlaceholder: '例：雰囲気 / ニュアンス / 間に合う',
    meaningPlaceholder: '例：氛围，气氛',
    sentencePlaceholder: '例：この店の{{雰囲気}}がとても好きだ。',
  },
  en: {
    code: 'en',
    shortLabel: '英',
    zhName: '英语',
    nativeName: 'English',
    bcp47: 'en-US',
    htmlLang: 'en',
    fontClass: 'font-en',
    accentVar: 'var(--en-accent)',
    softVar: 'var(--en-soft)',
    borderVar: 'var(--en-border)',
    termPlaceholder: 'e.g., nuance / take for granted',
    meaningPlaceholder: '例：细微差别；微妙的语感',
    sentencePlaceholder: 'e.g., You miss the {{nuance}} if you translate too literally.',
  },
  ko: {
    code: 'ko',
    shortLabel: '韩',
    zhName: '韩语',
    nativeName: '한국어',
    bcp47: 'ko-KR',
    htmlLang: 'ko',
    fontClass: 'font-ko',
    accentVar: 'var(--ko-accent)',
    softVar: 'var(--ko-soft)',
    borderVar: 'var(--ko-border)',
    termPlaceholder: '例：분위기 / 약속하다 / 국물',
    meaningPlaceholder: '例：氛围，气氛',
    sentencePlaceholder: '例：이 카페는 {{분위기}}가 진짜 좋네요.',
  },
};

export const JA_POS_PRESETS = [
  '五段动词',
  '一段动词',
  'サ变动词',
  '自动词',
  '他动词',
  'イ形容词',
  'ナ形容词',
  '名词',
  '副词',
  '惯用表达',
] as const;

export const KO_POS_PRESETS = [
  '名词',
  '动词',
  '形容词',
  '副词',
  '汉字词',
  '固有词',
  '外来语',
  '惯用语',
] as const;

export const EN_REGISTER_LABELS: Record<NonNullable<EnMeta['register']>, string> = {
  neutral: '中性 Neutral',
  casual: '口语 Casual',
  formal: '正式 Formal',
  written: '书面 Written',
  slang: '俚语 Slang',
};

export const PITCH_PRESETS = ['⓪', '①', '②', '③', '④', '⑤'] as const;

export type InputScript = 'ja' | 'ko' | 'en' | 'hanzi' | 'other';

/**
 * Classify raw search input script without conflating Chinese Hanzi with Japanese Kanji.
 */
export function detectInputScript(text: string): InputScript {
  const trimmed = text.trim();
  if (!trimmed) return 'other';

  // Hangul Syllables & Jamo -> Korean
  if (/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(trimmed)) {
    return 'ko';
  }
  // Hiragana or Katakana -> Japanese
  if (/[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF]/.test(trimmed)) {
    return 'ja';
  }
  // Latin letters without Hanzi -> English
  if (/[A-Za-z]/.test(trimmed) && !/[\u4E00-\u9FFF]/.test(trimmed)) {
    return 'en';
  }
  // Pure Hanzi / Kanji (possibly with numbers/punctuation)
  if (/[\u4E00-\u9FFF]/.test(trimmed)) {
    return 'hanzi';
  }
  return 'other';
}

// High-frequency Simplified Chinese characters & particles that do not appear as standard Japanese Kanji
const SIMPLIFIED_OR_ZH_GRAMMAR_RE =
  /[的了吗呢吧啊呀哦嗯啥咱这那哪们么没很太刚跟给把被让帮烦累饿坏错对请问谢欢迎说讲话语词书写读听见现观买卖车东门间关闭开时长专义习乡乱争亲亿仅从优伤伦伪传债倾偿储儿兑党兰兴养兽冲决况冻净凄准凉减凑几凤凭凯击划刚创删剂劝办务动励劲劳势勋汇区医华协单卢卧卫厂厅历厉压厌厕厢厦厨县双发变叙叠只叫叹吓吕吨启员呜呢哑哗哟哨哭唤啤啦啸喷嘘嘱团园围图圆圣场坏块坚坛坝坠垒垦垫报昼声处备复够头夸夹夺奋奖妆妇妈娇娱婴孙宁宝实宠审宪宽宾寝寻导寿将尔尘尴尬尽层屉届属屡屿岁岂岗岛岭峦崭币帅师帐帜帧帮广庄庆库应庙庞废异弃张弥弯弹归当录彻征径忆忧怀态怜总恳恶恼悦悬悯惊惧惨惩惫惬惭惯愤愿懒戏战扑执扩扫扬扰抚抛抠抡抢护担拟拢拣拥拦拧拨择挂挚挛挠挡挣挤挥捞损捡换捣据掷掺揉揽搀搁搂搅摇摊摆撑撤敌敛斋斩断无旧旷晒晓晕暂暖畅书会术机杀杂权杨极构枣枪枫柜柠标栈栋栏树栖样档桥桩梦检楼概樱橱欢欧歼残殴毁毕毙毡气氢氧汉污汤汹沟沦沧沪泞泪泽洁洒洼浆浇浊测济浑浓涂涌涛涝润涧涨涩淀渊渗渐渔温湾湿溃溅滚满滤滥滨滩潜澜灭灯灵灶灾灿炉炼炽烁烂烧烫热焕营爱爷牵牺状犹狮狱猎猪献玛环琐砖硕确码碍礼祷祸离秃种积称稳穷窃窍窝窥竞笔筑筛筹签简篮粮紧纠约级纪纯纱纲纳纵纷纸纹纺纽线练组绅细织终绊绍经结绕绘给绝统继绩绪续绳维绵综绿缓编缘缝缩缴罚罢罗翘翻职联聪肃肠肤肿胀胁胆胜胶脉脏脑脚脱脸腻腾舰舱艺节苏苹范茎茧荐荣药获蓝蔼蕴虏虑虚虽虾蚁蚕蛮蛰蝇蝉蜡补衬衫袜袭装裤规觅视览觉誉订认讨让训议讯记讳讶许论讼讽设访诀证评识诈诉诊译试诗诚诞询详误诱诸诺课谁调谅谈谊谋谎谐谓谜谣谨谱谴贝负贡财责贤败账货质贩贪贫贬购贯贱贴贵贷贸费贺贼贿资赏赐赔赖赚赛赠赢赶趋跃践踪踊轨软轰轻载较辅辆辈辉辑输辞辩边辽达迁过迈迎运进远违连迟迹适选逊递逻遗遥邮邻郁酿释鉴针钉钞钟钢钥钩钱钻铁铃铅铜铝铭银铸铺链销锁锅锋锡锦键镇镜镰闪闲闷闹闻阁阀阅阔队阳阴阵阶际陆陈险随隐隶难雏雕雾霉韧韩韵页顶项顺须顽顾顿颁颂预颅领颇颈频颗题颜额颠颤风飘飞饥饭饮饰饱饲饺饼饿馆马驱驴驶驻驼驾骂骄验骑骗骚骤鱼鲁鲜鲸鸟鸡鸣鸭鹅鹰麦齐齿龄龙龟]/;

/**
 * Heuristic to tell whether a pure-Hanzi query is likely Simplified Chinese or a Chinese phrase/sentence
 * rather than a Japanese Kanji headword (used in 'ja' auto mode).
 */
export function looksClearlyChinese(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || detectInputScript(trimmed) !== 'hanzi') return false;
  if (SIMPLIFIED_OR_ZH_GRAMMAR_RE.test(trimmed)) return true;
  // Pure Hanzi phrase of 5+ ideographs or containing Chinese sentence punctuation is almost always Chinese
  const hanziCount = (trimmed.match(/[\u4E00-\u9FFF]/g) ?? []).length;
  if (hanziCount >= 5) return true;
  if (/[，。？！、；：“”‘’]/.test(trimmed)) return true;
  return false;
}

/**
 * Auto-detect script from user input.
 * When `defaultKanjiToJa` is true, pure Hanzi/Kanji defaults to Japanese ('ja').
 * When false (used in bidirectional Omni-Search), pure Hanzi returns null so the active target language is preserved.
 */
export function detectLanguage(text: string, options?: { defaultKanjiToJa?: boolean }): Lang | null {
  const script = detectInputScript(text);
  if (script === 'ja' || script === 'ko' || script === 'en') {
    return script;
  }
  if (script === 'hanzi' && options?.defaultKanjiToJa) {
    return 'ja';
  }
  return null;
}

/**
 * Normalize term for duplicate matching within the same language.
 */
export function normalizeTerm(text: string, lang: Lang): string {
  const base = text.trim().normalize('NFKC');
  if (lang === 'en') {
    return base.toLowerCase().replace(/\s+/g, ' ');
  }
  return base.replace(/\s+/g, '');
}

/**
 * Parse a Japanese pitch accent string (e.g. "0", "⓪", "1", "①", "3") into integer drop position.
 */
export function parsePitchKernel(pitch?: string): number | null {
  if (!pitch) return null;
  const trimmed = pitch.trim();
  if (!trimmed) return null;

  const circled = '⓪①②③④⑤⑥⑦⑧⑨⑩⑪⑫';
  const idx = circled.indexOf(trimmed[0]);
  if (idx !== -1) return idx;

  const match = trimmed.match(/\d+/);
  if (match) {
    const n = Number.parseInt(match[0], 10);
    if (Number.isFinite(n) && n >= 0 && n <= 16) return n;
  }
  if (trimmed.includes('平板')) return 0;
  if (trimmed.includes('頭高') || trimmed.includes('头高')) return 1;
  return null;
}

export function formatPitchBadge(pitch?: string): string {
  if (!pitch) return '';
  const n = parsePitchKernel(pitch);
  if (n === null) return pitch;
  const circled = ['⓪', '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
  return n < circled.length ? circled[n] : `[${n}]`;
}

/**
 * Split Japanese kana reading into morae (combining small yoon kana like ゃゅょぁぃぅぇぉ with previous char).
 */
export function splitJapaneseMorae(reading: string): string[] {
  const cleaned = reading.trim().replace(/[・\s/()（）]/g, '');
  if (!cleaned) return [];
  const smallYoon = new Set(['ゃ', 'ゅ', 'ょ', 'ぁ', 'ぃ', 'ぅ', 'ぇ', 'ぉ', 'ゎ', 'ャ', 'ュ', 'ョ', 'ァ', 'ィ', 'ゥ', 'ェ', 'ォ', 'ヮ']);
  const morae: string[] = [];
  for (const ch of cleaned) {
    if (smallYoon.has(ch) && morae.length > 0) {
      morae[morae.length - 1] += ch;
    } else {
      morae.push(ch);
    }
  }
  return morae;
}

/**
 * Compute High/Low pitch pattern for Standard Tokyo Japanese:
 * - 0 (Heiban): L H H H ... (particle H)
 * - 1 (Atamadaka): H L L L ... (particle L)
 * - k >= 2 (Nakadaka/Odaka): L H ... H (up to index k-1) L ... (particle L if k == len)
 */
export function computePitchPattern(moraCount: number, kernel: number): { levels: ('H' | 'L')[]; particle: 'H' | 'L' } {
  const levels: ('H' | 'L')[] = [];
  for (let i = 0; i < moraCount; i++) {
    if (kernel === 0) {
      levels.push(i === 0 ? 'L' : 'H');
    } else if (kernel === 1) {
      levels.push(i === 0 ? 'H' : 'L');
    } else {
      if (i === 0) levels.push('L');
      else if (i < kernel) levels.push('H');
      else levels.push('L');
    }
  }
  const particle: 'H' | 'L' = kernel === 0 ? 'H' : 'L';
  return { levels, particle };
}

export interface ClozeSegment {
  text: string;
  isCloze: boolean;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build segments for a context sentence with cloze highlights/masks.
 * Priority 1: Explicit {{...}} markers.
 * Priority 2: Automatic matching of term / kanji / reading / verb stem / English inflections.
 */
export function parseClozeSegments(
  sentence: string,
  item: Pick<VocabItem, 'term' | 'lang' | 'meta'>,
): ClozeSegment[] {
  if (!sentence) return [];

  // 1. Explicit {{...}} syntax
  if (/\{\{.+?\}\}/.test(sentence)) {
    const segments: ClozeSegment[] = [];
    const regex = /\{\{(.+?)\}\}/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(sentence)) !== null) {
      if (match.index > lastIndex) {
        segments.push({ text: sentence.slice(lastIndex, match.index), isCloze: false });
      }
      segments.push({ text: match[1], isCloze: true });
      lastIndex = regex.lastIndex;
    }
    if (lastIndex < sentence.length) {
      segments.push({ text: sentence.slice(lastIndex), isCloze: false });
    }
    return segments;
  }

  // 2. Automatic match based on language-specific stems/variants
  const candidates = new Set<string>();
  const addCandidate = (s?: string) => {
    const clean = s?.trim();
    if (clean && clean.length >= 1) candidates.add(clean);
  };

  addCandidate(item.term);

  if (item.lang === 'ja') {
    const meta = item.meta as JaMeta;
    addCandidate(meta.kanji);
    addCandidate(meta.reading);
    // Stem for Japanese verbs/adjectives ending in る / い / う-row (length >= 2)
    for (const c of [item.term, meta.kanji, meta.reading]) {
      if (c && c.length >= 2 && /[るうくぐすつぬぶむい]$/.test(c)) {
        addCandidate(c.slice(0, -1));
      }
    }
  } else if (item.lang === 'ko') {
    const meta = item.meta as KoMeta;
    addCandidate(meta.baseForm);
    for (const c of [item.term, meta.baseForm]) {
      if (c && c.endsWith('하다') && c.length >= 3) {
        addCandidate(c.slice(0, -2)); // e.g. 약속하다 -> 약속
        addCandidate(c.slice(0, -1)); // 약속하
      } else if (c && c.endsWith('다') && c.length >= 2) {
        addCandidate(c.slice(0, -1)); // 먹다 -> 먹
      }
    }
  } else if (item.lang === 'en') {
    // Also match inflections via regex below
    addCandidate(item.term);
  }

  const sorted = Array.from(candidates)
    .filter((c) => c.length >= (item.lang === 'en' ? 2 : 1))
    .sort((a, b) => b.length - a.length);

  if (sorted.length === 0) {
    return [{ text: sentence, isCloze: false }];
  }

  let pattern: RegExp;
  if (item.lang === 'en') {
    // Match exact phrase or simple inflections (s, es, ed, ing, d, ly)
    const parts = sorted.map((c) => {
      const escaped = escapeRegExp(c);
      if (!c.includes(' ') && c.length >= 3) {
        const stem = c.endsWith('e') ? escapeRegExp(c.slice(0, -1)) : escaped;
        return `\\b(?:${escaped}(?:s|es|ed|ing|d|ly)?|${stem}(?:ing|ed|es|er|est))\\b`;
      }
      return `\\b${escaped}\\b`;
    });
    pattern = new RegExp(`(${parts.join('|')})`, 'gi');
  } else {
    pattern = new RegExp(`(${sorted.map(escapeRegExp).join('|')})`, 'g');
  }

  const segments: ClozeSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(sentence)) !== null) {
    if (match[0].length === 0) break;
    if (match.index > lastIndex) {
      segments.push({ text: sentence.slice(lastIndex, match.index), isCloze: false });
    }
    segments.push({ text: match[0], isCloze: true });
    lastIndex = pattern.lastIndex;
  }

  if (segments.length === 0) {
    return [{ text: sentence, isCloze: false }];
  }
  if (lastIndex < sentence.length) {
    segments.push({ text: sentence.slice(lastIndex), isCloze: false });
  }
  return segments;
}

/**
 * Strip {{ }} markers to get clean natural text for TTS reading.
 */
export function stripClozeMarkers(sentence: string): string {
  return sentence.replace(/\{\{(.+?)\}\}/g, '$1');
}

/**
 * Common Japanese Shinjitai <-> Traditional/Korean Hanja normalization map
 * Enables smart cross-language cognate detection between JA kanji and KO hanja (e.g. 雰囲気 <-> 雰圍氣, 図書館 <-> 圖書館).
 */
const SHINJITAI_TO_TRAD: Record<string, string> = {
  気: '氣', 図: '圖', 学: '學', 変: '變', 対: '對', 実: '實', 験: '驗', 発: '發',
  会: '會', 売: '賣', 読: '讀', 聴: '聽', 応: '應', 関: '關', 雑: '雜', 観: '觀',
  覚: '覺', 経: '經', 済: '濟', 訳: '譯', 駅: '驛', 国: '國', 体: '體', 礼: '禮',
  戦: '戰', 残: '殘', 仮: '假', 伝: '傳', 価: '價', 効: '效', 労: '勞', 励: '勵',
  勧: '勸', 圧: '壓', 営: '營', 団: '團', 囲: '圍', 声: '聲', 処: '處', 昼: '晝',
  旧: '舊', 栄: '榮', 楽: '樂', 権: '權', 様: '樣', 検: '檢', 欧: '歐', 歳: '歲',
  歴: '歷', 沢: '澤', 満: '滿', 点: '點', 焼: '燒', 独: '獨', 獣: '獸', 画: '畫',
  県: '縣', 真: '眞', 称: '稱', 総: '總', 繊: '纖', 続: '續', 脳: '腦', 蔵: '藏',
  薬: '藥', 虫: '蟲', 装: '裝', 覧: '覽', 証: '證', 豊: '豐', 賛: '贊', 転: '轉',
  軽: '輕', 辺: '邊', 遅: '遲', 鉄: '鐵', 鉱: '礦', 銭: '錢', 録: '錄', 静: '靜',
  顕: '顯', 騒: '騷', 髪: '髮', 闘: '鬪', 黒: '黑', 黙: '默', 広: '廣', 医: '醫',
  当: '當', 写: '寫', 浄: '淨', 択: '擇', 挙: '舉', 拠: '據', 拡: '擴', 払: '拂',
  担: '擔', 抜: '拔', 拝: '拜', 掲: '揭', 揺: '搖', 摂: '攝', 撃: '擊', 斎: '齋',
  条: '條', 来: '來', 桜: '櫻', 帰: '歸', 滝: '瀧', 渋: '澁',
  浅: '淺', 湾: '灣', 湿: '濕', 温: '溫', 滞: '滯', 炉: '爐', 為: '爲',
  狭: '狹', 献: '獻', 畳: '疊', 痴: '癡', 研: '硏',
  砕: '碎', 禅: '禪', 穂: '穗', 穏: '穩', 粋: '粹', 糸: '絲', 絵: '繪',
  継: '繼', 縁: '緣', 縄: '繩', 縦: '縱', 缶: '罐', 翻: '飜', 粛: '肅', 胆: '膽',
  臓: '臟', 舎: '舍', 舗: '舖', 荘: '莊', 薫: '薰', 蛍: '螢',
  蛮: '蠻', 襲: '襲', 触: '觸', 譲: '讓', 醸: '釀',
  釈: '釋', 酔: '醉', 鋳: '鑄', 鎮: '鎭', 陥: '陷', 険: '險', 随: '隨', 隠: '隱',
  霊: '靈', 頼: '賴', 顔: '顏', 駆: '驅', 髄: '髓', 麺: '麵',
  黄: '黃', 齢: '齡', 竜: '龍', 亀: '龜',
  // Simplified Chinese -> Traditional fallback for user inputs
  围: '圍', 气: '氣', 约: '約', 馆: '館', 书: '書', 准: '準', 备: '備',
};

export function extractNormalizedHanzi(text?: string): string {
  if (!text) return '';
  const chars = text.match(/[\u4E00-\u9FFF]/g);
  if (!chars) return '';
  return chars.map((ch) => SHINJITAI_TO_TRAD[ch] ?? ch).join('');
}

export interface CognateCandidate {
  item: VocabItem;
  reason: string;
  score: number;
}

/**
 * Find likely cross-language cognates (shared Hanja/Kanji or shared meaning keywords).
 */
export function findSmartCognateCandidates(
  target: { id?: string; lang: Lang; term: string; meaning: string; meta: VocabItem['meta'] },
  allItems: VocabItem[],
): CognateCandidate[] {
  const targetHanzi = new Set<string>();
  const addHanzi = (s?: string) => {
    const h = extractNormalizedHanzi(s);
    if (h.length >= 2) targetHanzi.add(h);
  };

  if (target.lang === 'ja') {
    const m = target.meta as JaMeta;
    addHanzi(m.kanji);
    addHanzi(target.term);
  } else if (target.lang === 'ko') {
    const m = target.meta as KoMeta;
    addHanzi(m.hanja);
    addHanzi(target.term);
  }

  // Extract meaningful tokens from Chinese/English meaning (length >= 2)
  const targetMeaningTokens = target.meaning
    .toLowerCase()
    .split(/[\s,，、;；/()（）·|]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  const candidates: CognateCandidate[] = [];

  for (const item of allItems) {
    if (item.id === target.id) continue;
    if (item.lang === target.lang) continue;

    let score = 0;
    let reason = '';

    // 1. Check Kanji <-> Hanja match
    const itemHanziList: string[] = [];
    if (item.lang === 'ja') {
      const m = item.meta as JaMeta;
      const h1 = extractNormalizedHanzi(m.kanji);
      const h2 = extractNormalizedHanzi(item.term);
      if (h1.length >= 2) itemHanziList.push(h1);
      if (h2.length >= 2) itemHanziList.push(h2);
    } else if (item.lang === 'ko') {
      const m = item.meta as KoMeta;
      const h1 = extractNormalizedHanzi(m.hanja);
      if (h1.length >= 2) itemHanziList.push(h1);
    }

    for (const th of targetHanzi) {
      for (const ih of itemHanziList) {
        if (th === ih) {
          score += 100;
          reason = `同源汉字词 · ${th}`;
        } else if (th.length >= 2 && ih.length >= 2 && (th.includes(ih) || ih.includes(th))) {
          score += 65;
          reason = `相近汉字词 · ${ih}`;
        }
      }
    }

    // 2. Check shared meaning keywords (great for loanwords like ニュアンス / nuance / 뉘앙스)
    if (targetMeaningTokens.length > 0 && item.meaning) {
      const lowerMeaning = item.meaning.toLowerCase();
      const matched = targetMeaningTokens.filter((tok) => lowerMeaning.includes(tok));
      if (matched.length > 0) {
        score += 30 + matched.length * 15;
        if (!reason) {
          reason = `同义联想 ·「${matched[0]}」`;
        }
      }
    }

    if (score > 0) {
      candidates.push({ item, reason, score });
    }
  }

  return candidates.sort((a, b) => b.score - a.score).slice(0, 6);
}

export function getLocalDayKey(timestamp: number = Date.now()): string {
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isIosSafariNonStandalone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return isIOS && !isStandalone;
}
