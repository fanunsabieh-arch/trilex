import type {
  AppSettings,
  EnMeta,
  JaMeta,
  KoMeta,
  Lang,
  PosTag,
  VocabItem,
} from '../../types/vocab';
import { formatPitchBadge } from '../../utils/langUtils';
import {
  inferPosForVocabItem,
  mergePosLists,
  normalizePosList,
} from '../../utils/posUtils';
import { fetchWithTimeout } from './http';
import type { LookupResult } from './types';

function extractJsonObject(raw: string): Record<string, unknown> {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  const slice = start !== -1 && end !== -1 ? cleaned.slice(start, end + 1) : cleaned;
  return JSON.parse(slice) as Record<string, unknown>;
}

function getLangMetaPromptSpec(lang: Lang): string {
  if (lang === 'ja') {
    return `日语词条。meta 字段必须包含:
  "kanji": "汉字写法(纯假名可空)",
  "reading": "假名读音",
  "pitchAccent": "东京标准声调核数字如 0/1/2/3",
  "pos": "词性(如五段动词/一段动词/サ变动词/イ形容词/ナ形容词/名词/自动词/他动词)",
  "pairedVerb": "如有对应自他动词则填写，否则留空"`;
  }
  if (lang === 'en') {
    return `英语词条。meta 字段必须包含:
  "phonetic": "IPA音标如 /ˈnjuː.ɑːns/",
  "collocations": ["高频搭配1", "高频搭配2", "高频搭配3"],
  "register": "neutral | casual | formal | slang | written 之一",
  "nuance": "词根、近义词辨析或典型语境说明(中文)"`;
  }
  return `韩语词条。meta 字段必须包含:
  "baseForm": "词干原形(如 -다)",
  "actualPronunciation": "实际连音/变音读法如 [약쏘카다]",
  "hanja": "对应汉字词如 約束(固有词留空)",
  "pos": "词性"`;
}

function parseMetaFromAi(
  lang: Lang,
  rawMeta: Record<string, unknown>,
  term: string,
  extraNuance?: string,
): JaMeta | EnMeta | KoMeta {
  if (lang === 'ja') {
    return {
      kanji: rawMeta.kanji ? String(rawMeta.kanji).trim() : undefined,
      reading: rawMeta.reading ? String(rawMeta.reading).trim() : '',
      pitchAccent: rawMeta.pitchAccent
        ? formatPitchBadge(String(rawMeta.pitchAccent))
        : undefined,
      pos: rawMeta.pos ? String(rawMeta.pos).trim() : undefined,
      pairedVerb: rawMeta.pairedVerb ? String(rawMeta.pairedVerb).trim() : undefined,
    };
  }
  if (lang === 'en') {
    const validReg = ['casual', 'formal', 'slang', 'written', 'neutral'];
    const reg =
      typeof rawMeta.register === 'string' && validReg.includes(rawMeta.register)
        ? (rawMeta.register as EnMeta['register'])
        : 'neutral';
    return {
      phonetic: rawMeta.phonetic ? String(rawMeta.phonetic).trim() : undefined,
      collocations: Array.isArray(rawMeta.collocations)
        ? rawMeta.collocations.map((x) => String(x).trim()).filter(Boolean).slice(0, 6)
        : [],
      register: reg,
      nuance: [rawMeta.nuance ? String(rawMeta.nuance).trim() : '', extraNuance ?? '']
        .filter(Boolean)
        .join(' '),
    };
  }
  return {
    baseForm: rawMeta.baseForm ? String(rawMeta.baseForm).trim() : term,
    actualPronunciation: rawMeta.actualPronunciation
      ? String(rawMeta.actualPronunciation).trim()
      : undefined,
    hanja: rawMeta.hanja ? String(rawMeta.hanja).trim() : undefined,
    pos: rawMeta.pos ? String(rawMeta.pos).trim() : undefined,
  };
}

async function callOpenAiJson(
  settings: Pick<AppSettings, 'aiBaseUrl' | 'aiApiKey' | 'aiModel'>,
  systemPrompt: string,
  userPrompt: string,
  timeoutMs: number = 25000,
): Promise<{ parsed: Record<string, unknown>; model: string }> {
  const apiKey = settings.aiApiKey?.trim();
  if (!apiKey) {
    throw new Error('请先在「统计与设置」中填写 OpenAI 兼容 API Key（如 DeepSeek）');
  }

  const baseUrl = (settings.aiBaseUrl?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = settings.aiModel?.trim() || 'gpt-4o-mini';

  const res = await fetchWithTimeout(
    `${baseUrl}/chat/completions`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    },
    timeoutMs,
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`AI 接口返回 HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('AI 未返回有效内容');
  }

  return { parsed: extractJsonObject(content), model };
}

/**
 * Single word / expression BYOK AI deep lookup.
 */
export async function lookupWithAi(
  query: string,
  lang: Lang,
  settings: Pick<AppSettings, 'aiBaseUrl' | 'aiApiKey' | 'aiModel'>,
): Promise<LookupResult> {
  const systemPrompt = `你是一位精通日/英/韩三语与语言学的词典编纂专家。用户可能输入单词、短语、变形词（如日语活用形/韩语变形）或整句。
请严格只输出一个合法 JSON 对象（不要任何多余文字或解释）：
{
  "term": "标准词典原形（若输入是变形词请还原为原形；若是短语/句型则提炼核心表达）",
  "meaning": "精准简明的中文核心释义",
  "pos": [{"coarse": "名词|动词|形容词|副词|短语|其他", "detail": "按语种细分，如五段·自动/一段·他动/サ変/い形容词/な形容词/可数名词/不可数名词/及物动词/不及物动词/活用词（可省略）"}],
  "nuanceNote": "简短的语境/语感/变形还原说明（中文，1-2句）",
  "exampleSentence": "一条自然地道、包含 {{目标词}} 挖空标记的例句",
  "exampleTranslation": "例句中文翻译",
  "meta": { ... }
}
目标语种要求：${getLangMetaPromptSpec(lang)}`;

  const { parsed, model } = await callOpenAiJson(
    settings,
    systemPrompt,
    `请解析（语种=${lang}）：${query.trim()}`,
    22000,
  );

  const term = String(parsed.term || query.trim()).trim();
  const meaning = String(parsed.meaning || '').trim();
  const nuanceNote = parsed.nuanceNote ? String(parsed.nuanceNote).trim() : undefined;
  const exampleSentence = parsed.exampleSentence ? String(parsed.exampleSentence).trim() : '';
  const exampleTranslation = parsed.exampleTranslation
    ? String(parsed.exampleTranslation).trim()
    : undefined;
  const rawMeta = (parsed.meta && typeof parsed.meta === 'object'
    ? parsed.meta
    : {}) as Record<string, unknown>;

  const meta = parseMetaFromAi(lang, rawMeta, term, nuanceNote);
  const aiPos = normalizePosList(parsed.pos);
  const pos =
    aiPos.length > 0
      ? aiPos
      : inferPosForVocabItem({ lang, term, meaning, meta, tags: [] });

  return {
    id: `ai-${lang}-${term}-${Date.now()}`,
    lang,
    term,
    meaning,
    secondaryMeanings: nuanceNote ? [nuanceNote] : undefined,
    audioUrls: [],
    examples: exampleSentence
      ? [{ sentence: exampleSentence, translation: exampleTranslation, source: 'AI 解析' }]
      : [],
    sources: [`AI · ${model}`],
    badges: ['AI 深度解析'],
    pos,
    meta,
    isAi: true,
  };
}

/**
 * Determine whether an Inbox item is missing useful structured details (meaning, meta fields, or context).
 */
export function needsAiEnrichment(item: VocabItem): boolean {
  if (!item.meaning.trim()) return true;
  if (item.contexts.length === 0) return true;
  if (item.lang === 'ja') {
    const m = item.meta as JaMeta;
    return !m.reading?.trim() || !m.pitchAccent?.trim() || !m.pos?.trim();
  }
  if (item.lang === 'en') {
    const m = item.meta as EnMeta;
    return !m.phonetic?.trim() || m.collocations.length === 0 || !m.nuance?.trim();
  }
  const m = item.meta as KoMeta;
  return !m.actualPronunciation?.trim() || !m.pos?.trim();
}

export interface EnrichedPatch {
  meaning: string;
  meta: VocabItem['meta'];
  pos?: PosTag[];
  newContext?: { sentence: string; translation?: string; source: string };
}

/**
 * Non-destructively enrich an existing VocabItem using BYOK AI:
 * preserves every field the user already filled, and only populates empty/missing fields.
 */
export async function enrichVocabItemWithAi(
  item: VocabItem,
  settings: Pick<AppSettings, 'aiBaseUrl' | 'aiApiKey' | 'aiModel'>,
): Promise<EnrichedPatch> {
  const aiResult = await lookupWithAi(item.term, item.lang, settings);

  const mergedMeaning = item.meaning.trim() || aiResult.meaning;
  let mergedMeta: VocabItem['meta'];

  if (item.lang === 'ja') {
    const cur = item.meta as JaMeta;
    const gen = aiResult.meta as JaMeta;
    mergedMeta = {
      kanji: cur.kanji?.trim() || gen.kanji,
      reading: cur.reading?.trim() || gen.reading || '',
      pitchAccent: cur.pitchAccent?.trim() || gen.pitchAccent,
      pos: cur.pos?.trim() || gen.pos,
      pairedVerb: cur.pairedVerb?.trim() || gen.pairedVerb,
    };
  } else if (item.lang === 'en') {
    const cur = item.meta as EnMeta;
    const gen = aiResult.meta as EnMeta;
    mergedMeta = {
      phonetic: cur.phonetic?.trim() || gen.phonetic,
      collocations: cur.collocations.length > 0 ? cur.collocations : gen.collocations,
      register: cur.register && cur.register !== 'neutral' ? cur.register : gen.register ?? 'neutral',
      nuance: cur.nuance?.trim() || gen.nuance,
    };
  } else {
    const cur = item.meta as KoMeta;
    const gen = aiResult.meta as KoMeta;
    mergedMeta = {
      baseForm: cur.baseForm?.trim() || gen.baseForm,
      actualPronunciation: cur.actualPronunciation?.trim() || gen.actualPronunciation,
      hanja: cur.hanja?.trim() || gen.hanja,
      pos: cur.pos?.trim() || gen.pos,
    };
  }

  const firstEx = aiResult.examples[0];
  const newContext =
    item.contexts.length === 0 && firstEx
      ? {
          sentence: firstEx.sentence,
          translation: firstEx.translation,
          source: 'AI 补全',
        }
      : undefined;

  const mergedPos =
    item.pos && item.pos.length > 0
      ? mergePosLists(item.pos)
      : aiResult.pos && aiResult.pos.length > 0
        ? aiResult.pos
        : inferPosForVocabItem({
            lang: item.lang,
            term: item.term,
            meaning: mergedMeaning,
            meta: mergedMeta,
            tags: item.tags,
          });

  return {
    meaning: mergedMeaning,
    meta: mergedMeta,
    pos: mergedPos,
    newContext,
  };
}

export interface TextBreakdownResult {
  translation: string;
  grammarNote?: string;
  items: LookupResult[];
  model: string;
}

/**
 * Sentence / paragraph / subtitle breakdown:
 * Translates the passage, explains key grammar/nuance, and extracts high-value expressions
 * with their original context sentences pre-marked with {{cloze}} brackets.
 */
export async function breakdownTextWithAi(
  rawText: string,
  lang: Lang,
  settings: Pick<AppSettings, 'aiBaseUrl' | 'aiApiKey' | 'aiModel'>,
  options: { maxItems?: number; sourceName?: string } = {},
): Promise<TextBreakdownResult> {
  const maxItems = options.maxItems ?? 5;
  const sourceLabel = options.sourceName?.trim() || '原句拆解';

  const systemPrompt = `你是一位精通日/英/韩三语教学的语言学习助手。用户会输入一段原文（可能是一句剧集台词、新闻段落、字幕片段、或照片实况文本）。
请先给出自然准确的中文翻译和 1-2 句核心语法/语感点拨，然后从原文中挑选最值得积累的 2 到 ${maxItems} 个核心生词、惯用短语或地道表达（跳过太基础的词如 is/the/です/있다），还原为标准词典原形，并尽量保留包含该词的原文原句且用 {{...}} 标出该词在原句中的位置。

请严格只输出一个合法 JSON 对象（不要任何多余解释）：
{
  "translation": "整句或片段的自然中文译文",
  "grammarNote": "简明扼要的核心语法结构、活用或语感说明（中文，1-2句）",
  "items": [
    {
      "term": "词典标准原形（短语保持完整短语）",
      "meaning": "贴合本语境的简洁中文释义",
      "pos": [{"coarse": "名词|动词|形容词|副词|短语|其他", "detail": "按语种细分，可省略"}],
      "nuanceNote": "简短用法说明或原句活用形态说明（可选）",
      "contextSentence": "包含该表达的原文原句，并用 {{目标词}} 标记挖空位置",
      "contextTranslation": "该例句的中文译文",
      "meta": { ... }
    }
  ]
}
每条 item 的 meta 字段要求：${getLangMetaPromptSpec(lang)}`;

  const { parsed, model } = await callOpenAiJson(
    settings,
    systemPrompt,
    `目标语种=${lang}，最多提取 ${maxItems} 个高价值表达：\n\n${rawText.trim().slice(0, 3800)}`,
    35000,
  );

  const translation = String(parsed.translation || '').trim();
  const grammarNote = parsed.grammarNote ? String(parsed.grammarNote).trim() : undefined;
  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];

  const items: LookupResult[] = rawItems
    .slice(0, maxItems)
    .map((entry, idx): LookupResult | null => {
      if (!entry || typeof entry !== 'object') return null;
      const obj = entry as Record<string, unknown>;
      const term = String(obj.term || '').trim();
      if (!term) return null;

      const meaning = String(obj.meaning || '').trim();
      const nuanceNote = obj.nuanceNote ? String(obj.nuanceNote).trim() : undefined;
      const contextSentence = String(obj.contextSentence || '').trim();
      const contextTranslation = obj.contextTranslation
        ? String(obj.contextTranslation).trim()
        : undefined;
      const rawMeta = (obj.meta && typeof obj.meta === 'object'
        ? obj.meta
        : {}) as Record<string, unknown>;

      const meta = parseMetaFromAi(lang, rawMeta, term, nuanceNote);
      const aiPos = normalizePosList(obj.pos);
      const pos =
        aiPos.length > 0
          ? aiPos
          : inferPosForVocabItem({ lang, term, meaning, meta, tags: [] });

      return {
        id: `ai-extract-${lang}-${term}-${idx}-${Date.now()}`,
        lang,
        term,
        meaning,
        secondaryMeanings: nuanceNote ? [nuanceNote] : undefined,
        audioUrls: [],
        examples: contextSentence
          ? [
              {
                sentence: contextSentence,
                translation: contextTranslation,
                source: sourceLabel,
              },
            ]
          : [],
        sources: [`AI 拆解 · ${model}`],
        badges: ['句中提炼'],
        pos,
        meta,
        isAi: true,
      };
    })
    .filter((x): x is LookupResult => x !== null);

  return {
    translation,
    grammarNote,
    items,
    model,
  };
}

export interface ZhTranslateAiResult {
  naturalSentence?: string;
  naturalSentenceReading?: string;
  usageNote?: string;
  items: LookupResult[];
  model: string;
}

/**
 * Reverse AI lookup (manual trigger): translates a Chinese word, phrase, or sentence
 * into 2-4 idiomatic target-language expressions with full language-specific metadata,
 * usage/register nuance comparisons, and {{cloze}} example sentences.
 */
export async function translateZhWithAi(
  zhQuery: string,
  targetLang: Lang,
  settings: Pick<AppSettings, 'aiBaseUrl' | 'aiApiKey' | 'aiModel'>,
): Promise<ZhTranslateAiResult> {
  const targetName = targetLang === 'ja' ? '日语' : targetLang === 'en' ? '英语' : '韩语';
  const isSentence = zhQuery.trim().length >= 8 || /[，。？！、,.?!]/.test(zhQuery);

  const systemPrompt = `你是一位精通中文与${targetName}地道表达的双语词典专家。用户会输入一个中文词、口语短语或中文整句，希望译成最地道自然的${targetName}表达并收入生词本。
请严格只输出一个合法 JSON 对象（不要任何多余文字或解释）：
{
  "naturalSentence": "${isSentence ? `整句中文最自然地道的${targetName}翻译` : `如输入是短语/句子则给出完整${targetName}译句，单词可留空字符串`}",
  "naturalSentenceReading": "${targetLang === 'ja' ? '如果 naturalSentence 非空，给出平假名读音提示，否则留空' : ''}",
  "usageNote": "1-2句中文，简明对比下面几个${targetName}表达在口语/书面语或使用场合上的核心差异",
  "items": [
    {
      "term": "最常用地道的${targetName}标准词条原形（单词或高频短语）",
      "meaning": "简洁中文释义（保留用户输入的中文核心意思，并括号标注该词特有语感，如：尴尬的（偏场面不自然））",
      "pos": [{"coarse": "名词|动词|形容词|副词|短语|其他", "detail": "按语种细分，可省略"}],
      "nuanceNote": "简短使用场合/语气说明（中文，1句）",
      "exampleSentence": "一条自然地道、包含 {{目标词}} 挖空标记的${targetName}例句",
      "exampleTranslation": "例句中文翻译",
      "meta": { ... }
    }
  ]
}
要求：
1. items 返回 2 到 4 个母语者真正高频使用的地道${targetName}表达（按最常用优先排序，避免生硬直译）。
2. 每条 item 的 meta 字段必须严格满足：${getLangMetaPromptSpec(targetLang)}`;

  const { parsed, model } = await callOpenAiJson(
    settings,
    systemPrompt,
    `请将以下中文地道译为${targetName}（targetLang=${targetLang}）：${zhQuery.trim()}`,
    30000,
  );

  const naturalSentence = parsed.naturalSentence ? String(parsed.naturalSentence).trim() : undefined;
  const naturalSentenceReading = parsed.naturalSentenceReading
    ? String(parsed.naturalSentenceReading).trim()
    : undefined;
  const usageNote = parsed.usageNote ? String(parsed.usageNote).trim() : undefined;
  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];

  const dirBadge = targetLang === 'ja' ? 'AI 中→日' : targetLang === 'en' ? 'AI 中→英' : 'AI 中→韩';

  const items: LookupResult[] = rawItems
    .slice(0, 4)
    .map((entry, idx): LookupResult | null => {
      if (!entry || typeof entry !== 'object') return null;
      const obj = entry as Record<string, unknown>;
      const term = String(obj.term || '').trim();
      if (!term) return null;

      const meaning = String(obj.meaning || zhQuery.trim()).trim();
      const nuanceNote = obj.nuanceNote ? String(obj.nuanceNote).trim() : undefined;
      const exampleSentence = obj.exampleSentence ? String(obj.exampleSentence).trim() : '';
      const exampleTranslation = obj.exampleTranslation
        ? String(obj.exampleTranslation).trim()
        : undefined;
      const rawMeta = (obj.meta && typeof obj.meta === 'object'
        ? obj.meta
        : {}) as Record<string, unknown>;

      const meta = parseMetaFromAi(targetLang, rawMeta, term, nuanceNote);
      const aiPos = normalizePosList(obj.pos);
      const pos =
        aiPos.length > 0
          ? aiPos
          : inferPosForVocabItem({ lang: targetLang, term, meaning, meta, tags: [] });

      return {
        id: `ai-zh2${targetLang}-${term}-${idx}-${Date.now()}`,
        lang: targetLang,
        term,
        meaning,
        secondaryMeanings: nuanceNote ? [nuanceNote] : undefined,
        audioUrls: [],
        examples: exampleSentence
          ? [{ sentence: exampleSentence, translation: exampleTranslation, source: 'AI 地道译词' }]
          : [],
        sources: [`AI · ${model}`],
        badges: [dirBadge],
        pos,
        meta,
        isAi: true,
      };
    })
    .filter((x): x is LookupResult => x !== null);

  return {
    naturalSentence: naturalSentence || undefined,
    naturalSentenceReading: naturalSentenceReading || undefined,
    usageNote: usageNote || undefined,
    items,
    model,
  };
}
