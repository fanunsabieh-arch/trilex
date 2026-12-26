import type { AppSettings, EnMeta, JaMeta, KoMeta, Lang } from '../../types/vocab';
import { formatPitchBadge } from '../../utils/langUtils';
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

/**
 * Optional BYOK OpenAI-compatible AI deep lookup.
 * Returns strict structured JSON ready for 1-tap saving into TriLex.
 */
export async function lookupWithAi(
  query: string,
  lang: Lang,
  settings: Pick<AppSettings, 'aiBaseUrl' | 'aiApiKey' | 'aiModel'>,
): Promise<LookupResult> {
  const apiKey = settings.aiApiKey?.trim();
  if (!apiKey) {
    throw new Error('请先在「统计与设置」中填写 OpenAI 兼容 API Key 后再使用 AI 深度解析');
  }

  const baseUrl = (settings.aiBaseUrl?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = settings.aiModel?.trim() || 'gpt-4o-mini';

  const langSpec =
    lang === 'ja'
      ? `日语词条。meta 字段必须包含:
  "kanji": "汉字写法(纯假名可空)",
  "reading": "假名读音",
  "pitchAccent": "东京标准声调核数字如 0/1/2/3",
  "pos": "词性(如五段动词/一段动词/サ变动词/イ形容词/ナ形容词/名词/自动词/他动词)",
  "pairedVerb": "如有对应自他动词则填写，否则留空"`
      : lang === 'en'
        ? `英语词条。meta 字段必须包含:
  "phonetic": "IPA音标如 /ˈnjuː.ɑːns/",
  "collocations": ["高频搭配1", "高频搭配2", "高频搭配3"],
  "register": "neutral | casual | formal | slang | written 之一",
  "nuance": "词根、近义词辨析或典型语境说明(中文)"`
        : `韩语词条。meta 字段必须包含:
  "baseForm": "词干原形(如 -다)",
  "actualPronunciation": "实际连音/变音读法如 [약쏘카다]",
  "hanja": "对应汉字词如 約束(固有词留空)",
  "pos": "词性"`;

  const systemPrompt = `你是一位精通日/英/韩三语与语言学的词典编纂专家。用户可能输入单词、短语、变形词（如日语活用形/韩语变形）或整句。
请严格只输出一个合法 JSON 对象（不要任何多余文字或解释）：
{
  "term": "标准词典原形（若输入是变形词请还原为原形；若是短语/句型则提炼核心表达）",
  "meaning": "精准简明的中文核心释义",
  "nuanceNote": "简短的语境/语感/变形还原说明（中文，1-2句）",
  "exampleSentence": "一条自然地道、包含 {{目标词}} 挖空标记的例句",
  "exampleTranslation": "例句中文翻译",
  "meta": { ... }
}
目标语种要求：${langSpec}`;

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
          { role: 'user', content: `请解析（语种=${lang}）：${query.trim()}` },
        ],
      }),
    },
    18000,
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

  const parsed = extractJsonObject(content);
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

  let meta: JaMeta | EnMeta | KoMeta;
  if (lang === 'ja') {
    meta = {
      kanji: rawMeta.kanji ? String(rawMeta.kanji).trim() : undefined,
      reading: rawMeta.reading ? String(rawMeta.reading).trim() : '',
      pitchAccent: rawMeta.pitchAccent
        ? formatPitchBadge(String(rawMeta.pitchAccent))
        : undefined,
      pos: rawMeta.pos ? String(rawMeta.pos).trim() : undefined,
      pairedVerb: rawMeta.pairedVerb ? String(rawMeta.pairedVerb).trim() : undefined,
    };
  } else if (lang === 'en') {
    const validReg = ['casual', 'formal', 'slang', 'written', 'neutral'];
    const reg =
      typeof rawMeta.register === 'string' && validReg.includes(rawMeta.register)
        ? (rawMeta.register as EnMeta['register'])
        : 'neutral';
    meta = {
      phonetic: rawMeta.phonetic ? String(rawMeta.phonetic).trim() : undefined,
      collocations: Array.isArray(rawMeta.collocations)
        ? rawMeta.collocations.map((x) => String(x).trim()).filter(Boolean).slice(0, 6)
        : [],
      register: reg,
      nuance: [rawMeta.nuance ? String(rawMeta.nuance).trim() : '', nuanceNote ?? '']
        .filter(Boolean)
        .join(' '),
    };
  } else {
    meta = {
      baseForm: rawMeta.baseForm ? String(rawMeta.baseForm).trim() : term,
      actualPronunciation: rawMeta.actualPronunciation
        ? String(rawMeta.actualPronunciation).trim()
        : undefined,
      hanja: rawMeta.hanja ? String(rawMeta.hanja).trim() : undefined,
      pos: rawMeta.pos ? String(rawMeta.pos).trim() : undefined,
    };
  }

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
    meta,
    isAi: true,
  };
}
