import type { KoMeta } from '../../types/vocab';
import { fetchWithTimeout, resolveDictApiBase, stripHtmlTags } from './http';
import type { LookupExample, LookupOptions, LookupResult, SourceStatus } from './types';

function xmlText(parent: Element, tagName: string): string {
  return parent.getElementsByTagName(tagName)[0]?.textContent?.trim() ?? '';
}

const KO_POS_MAP: Record<string, string> = {
  명사: '名词',
  동사: '动词',
  형용사: '形容词',
  부사: '副词',
  대명사: '代词',
  수사: '数词',
  관형사: '冠词',
  감탄사: '感叹词',
  조사: '助词',
  의존명사: '依存名词',
  보조동사: '补助动词',
  보조형용사: '补助形容词',
  '품사 없음': '短语 / 表达',
};

const KO_GRADE_MAP: Record<string, string> = {
  초급: '初级',
  중급: '中级',
  고급: '高级',
};

function formatKrDictError(code: string, message: string): string {
  switch (code) {
    case '020':
      return '密钥未注册或填错';
    case '021':
      return '密钥暂未启用';
    case '010':
      return '今日配额已达上限';
    case '103':
      return '参数错误(num)';
    default:
      return message || `错误码 ${code}`;
  }
}

async function fetchKrDictKo(
  query: string,
  apiKey: string,
  base: string,
): Promise<LookupResult[]> {
  // KrDict Open API strictly requires num between 10 and 100 (values < 10 fail with error 103!)
  const url = `${base}/krdict/api/search?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&translated=y&trans_lang=11&num=10`;
  const res = await fetchWithTimeout(url, {}, 6500);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xmlTextBody = await res.text();

  const doc = new DOMParser().parseFromString(xmlTextBody, 'text/xml');
  const errorNode = doc.getElementsByTagName('error')[0];
  if (errorNode) {
    const code = xmlText(errorNode, 'error_code');
    const msg = xmlText(errorNode, 'message');
    throw new Error(formatKrDictError(code, msg));
  }

  const items = Array.from(doc.getElementsByTagName('item'));
  return items.slice(0, 6).map((el, idx) => {
    const word = xmlText(el, 'word') || query.trim();
    const origin = xmlText(el, 'origin') || undefined;
    const rawPos = xmlText(el, 'pos');
    const pos = rawPos ? KO_POS_MAP[rawPos] ?? rawPos : undefined;
    const pron = xmlText(el, 'pronunciation');
    const actualPronunciation = pron ? (pron.startsWith('[') ? pron : `[${pron}]`) : undefined;
    const rawGrade = xmlText(el, 'word_grade');
    const gradeBadge = rawGrade && KO_GRADE_MAP[rawGrade] ? KO_GRADE_MAP[rawGrade] : undefined;

    const senses = Array.from(el.getElementsByTagName('sense'));
    const zhWords: string[] = [];
    const detailNotes: string[] = [];

    for (const s of senses.slice(0, 3)) {
      const translations = Array.from(s.getElementsByTagName('translation'));
      const zhTrans =
        translations.find((t) => xmlText(t, 'trans_lang').includes('중국')) ?? translations[0];

      if (zhTrans) {
        const tw = xmlText(zhTrans, 'trans_word');
        const td = xmlText(zhTrans, 'trans_dfn');
        if (tw && !zhWords.includes(tw)) zhWords.push(tw);
        else if (td && !zhWords.includes(td)) zhWords.push(td);
        if (td && td !== tw && detailNotes.length < 3) detailNotes.push(td);
      }
      const koDef = xmlText(s, 'definition');
      if (koDef && detailNotes.length < 3) detailNotes.push(koDef);
    }

    const hanjaMatch = origin?.match(/[\u4E00-\u9FFF]+/);
    const hanja = hanjaMatch ? hanjaMatch[0] : undefined;

    const meta: KoMeta = {
      baseForm: word,
      actualPronunciation,
      hanja,
      pos,
    };

    return {
      id: `ko-krdict-${word}-${idx}`,
      lang: 'ko',
      term: word,
      meaning: zhWords.join('；') || detailNotes[0] || '',
      secondaryMeanings: detailNotes,
      audioUrls: [`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(word)}&le=ko`],
      examples: [],
      sources: ['国立国语院'],
      common: gradeBadge === '初级' || gradeBadge === '中级',
      badges: gradeBadge ? [gradeBadge] : undefined,
      meta,
    };
  });
}

interface ParsedYoudaoKo {
  term: string;
  zhMeanings: string[];
  pos?: string;
  audioUrl?: string;
  examples: LookupExample[];
}

async function fetchYoudaoKo(query: string, base: string): Promise<ParsedYoudaoKo | null> {
  const url = `${base}/youdao/jsonapi?le=ko&q=${encodeURIComponent(query)}`;
  const res = await fetchWithTimeout(url, {}, 4000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as Record<string, unknown>;

  const kc = data.kc as {
    word?: Array<{
      trs?: Array<{
        pos?: string;
        tr?: Array<{
          l?: { i?: string[] };
          exam?: {
            i?: Array<{
              f?: { l?: { i?: string[] | string } };
              n?: { l?: { i?: string[] | string } };
            }>;
          };
        }>;
      }>;
    }>;
  } | undefined;

  const simple = data.simple as {
    word?: Array<{ speech?: string; 'return-phrase'?: string }>;
  } | undefined;

  const zhMeanings: string[] = [];
  let pos: string | undefined;
  const examples: LookupExample[] = [];

  for (const group of kc?.word?.[0]?.trs ?? []) {
    if (!pos && group.pos) pos = group.pos;
    for (const tr of group.tr ?? []) {
      for (const line of tr.l?.i ?? []) {
        const clean = stripHtmlTags(String(line)).replace(/[。.]$/, '');
        if (clean && !zhMeanings.includes(clean)) zhMeanings.push(clean);
      }
    }
  }

  if (zhMeanings.length === 0) {
    const webTrans = data.web_trans as {
      'web-translation'?: Array<{ trans?: Array<{ value?: string }> }>;
    } | undefined;
    for (const t of webTrans?.['web-translation']?.[0]?.trans?.slice(0, 3) ?? []) {
      if (t.value) zhMeanings.push(stripHtmlTags(t.value));
    }
  }

  const blng = data.blng_sents_part as {
    'sentence-pair'?: Array<{ sentence?: string; 'sentence-translation'?: string }>;
  } | undefined;
  for (const sp of blng?.['sentence-pair'] ?? []) {
    if (sp.sentence && examples.length < 3) {
      examples.push({
        sentence: stripHtmlTags(sp.sentence),
        translation: sp['sentence-translation'] ? stripHtmlTags(sp['sentence-translation']) : undefined,
        source: '有道韩汉',
      });
    }
  }

  if (zhMeanings.length === 0) return null;

  const speech = simple?.word?.[0]?.speech;
  const audioUrl = speech
    ? `https://dict.youdao.com/dictvoice?audio=${speech}`
    : `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(query)}&le=ko`;

  return {
    term: simple?.word?.[0]?.['return-phrase'] || query.trim(),
    zhMeanings,
    pos,
    audioUrl,
    examples,
  };
}

interface ParsedWiktionaryKo {
  term: string;
  hanja?: string;
  pronunciation?: string;
  pos?: string;
  enDefs: string[];
}

async function fetchWiktionaryKo(query: string, base: string): Promise<ParsedWiktionaryKo | null> {
  const url = `${base}/wiktionary/api/v1/entries/ko/${encodeURIComponent(query)}`;
  const res = await fetchWithTimeout(url, {}, 4000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as {
    word?: string;
    entries?: Array<{
      partOfSpeech?: string;
      pronunciations?: Array<{ type?: string; text?: string; tags?: string[] }>;
      forms?: Array<{ word?: string; tags?: string[] }>;
      senses?: Array<{ definition?: string }>;
    }>;
  };

  const entry = data.entries?.[0];
  if (!entry) return null;

  const hanjaForm = entry.forms?.find((f) =>
    f.tags?.some((t) => t.toLowerCase().includes('hanja')),
  );
  const hanja = hanjaForm?.word && /[\u4E00-\u9FFF]/.test(hanjaForm.word) ? hanjaForm.word : undefined;

  const hangulPron = entry.pronunciations?.find(
    (p) => p.text && /[\uAC00-\uD7AF]/.test(p.text),
  );
  const ipaPron = entry.pronunciations?.[0];
  const pronunciation = hangulPron?.text || ipaPron?.text;

  const enDefs = (entry.senses ?? [])
    .slice(0, 3)
    .map((s) => s.definition)
    .filter((d): d is string => Boolean(d));

  const posMap: Record<string, string> = {
    noun: '名词',
    verb: '动词',
    adjective: '形容词',
    adverb: '副词',
  };

  return {
    term: data.word || query.trim(),
    hanja,
    pronunciation,
    pos: entry.partOfSpeech ? posMap[entry.partOfSpeech.toLowerCase()] ?? entry.partOfSpeech : undefined,
    enDefs,
  };
}

export async function lookupKorean(
  query: string,
  options: LookupOptions = {},
): Promise<{ results: LookupResult[]; statuses: SourceStatus[] }> {
  const base = resolveDictApiBase(options.dictProxyBaseUrl);
  const statuses: SourceStatus[] = [];

  // 1. If user configured National Institute of Korean Language (KrDict) API Key, query KrDict in parallel with Youdao (for bilingual examples)
  const apiKey = options.krdictApiKey?.trim();
  if (apiKey) {
    const [krRes, ydRes] = await Promise.allSettled([
      fetchKrDictKo(query, apiKey, base),
      fetchYoudaoKo(query, base),
    ]);

    const youdao = ydRes.status === 'fulfilled' ? ydRes.value : null;

    if (krRes.status === 'fulfilled' && krRes.value.length > 0) {
      statuses.push({ name: '国立国语院', ok: true });
      if (youdao && youdao.examples.length > 0) {
        statuses.push({ name: '有道例句', ok: true });
      }
      const enriched = krRes.value.map((item, idx) => {
        if (idx === 0 && youdao && youdao.examples.length > 0) {
          return {
            ...item,
            examples: youdao.examples,
            sources: [...item.sources, '有道例句'],
          };
        }
        return item;
      });
      return { results: enriched, statuses };
    }

    const krErr =
      krRes.status === 'rejected'
        ? (krRes.reason as Error)?.message || String(krRes.reason)
        : '无收录词条';
    statuses.push({ name: '国立国语院', ok: false, error: krErr });

    // KrDict failed or had no entry: fall back seamlessly to Youdao + Wiktionary
    let wiki: ParsedWiktionaryKo | null = null;
    try {
      wiki = await fetchWiktionaryKo(query, base);
      statuses.push({ name: 'Wiktionary', ok: Boolean(wiki) });
    } catch (e) {
      statuses.push({ name: 'Wiktionary', ok: false, error: String(e) });
    }
    statuses.push({ name: '有道韩汉', ok: Boolean(youdao) });

    if (!youdao && !wiki) return { results: [], statuses };
    return { results: [buildFallbackKoResult(query, youdao, wiki)], statuses };
  }

  // 2. Default (no KrDict API Key): Parallel Youdao KO-ZH + Wiktionary KO
  const [youdaoRes, wikiRes] = await Promise.allSettled([
    fetchYoudaoKo(query, base),
    fetchWiktionaryKo(query, base),
  ]);

  let youdao: ParsedYoudaoKo | null = null;
  if (youdaoRes.status === 'fulfilled') {
    youdao = youdaoRes.value;
    statuses.push({ name: '有道韩汉', ok: Boolean(youdao) });
  } else {
    statuses.push({ name: '有道韩汉', ok: false, error: String(youdaoRes.reason) });
  }

  let wiki: ParsedWiktionaryKo | null = null;
  if (wikiRes.status === 'fulfilled') {
    wiki = wikiRes.value;
    statuses.push({ name: 'Wiktionary', ok: Boolean(wiki) });
  } else {
    statuses.push({ name: 'Wiktionary', ok: false, error: String(wikiRes.reason) });
  }

  if (!youdao && !wiki) {
    return { results: [], statuses };
  }

  return { results: [buildFallbackKoResult(query, youdao, wiki)], statuses };
}

function buildFallbackKoResult(
  query: string,
  youdao: ParsedYoudaoKo | null,
  wiki: ParsedWiktionaryKo | null,
): LookupResult {
  const sources: string[] = [];
  if (youdao) sources.push('有道韩汉');
  if (wiki) sources.push('Wiktionary');

  const term = youdao?.term || wiki?.term || query.trim();
  const meta: KoMeta = {
    baseForm: term,
    actualPronunciation: wiki?.pronunciation,
    hanja: wiki?.hanja,
    pos: wiki?.pos || youdao?.pos,
  };

  return {
    id: `ko-${term}`,
    lang: 'ko',
    term,
    meaning:
      youdao && youdao.zhMeanings.length > 0
        ? youdao.zhMeanings.slice(0, 3).join('；')
        : wiki?.enDefs[0] ?? '',
    secondaryMeanings: wiki?.enDefs,
    audioUrls: youdao?.audioUrl ? [youdao.audioUrl] : [],
    examples: youdao?.examples ?? [],
    sources,
    meta,
  };
}
