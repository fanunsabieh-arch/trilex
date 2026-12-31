import type { KoMeta } from '../../types/vocab';
import { mergePosLists, parseKoreanPosTags, posTagsToLegacyMetaString } from '../../utils/posUtils';
import {
  fetchDualPath,
  fetchResilient,
  formatShortFetchError,
  resolveDictApiBase,
  stripHtmlTags,
} from './http';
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
  // Try direct browser GET first (CORS simple request, cuts out overseas proxy hop),
  // then seamlessly fall back to the Cloudflare Worker proxy with generous mobile patience.
  const qs = `key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&translated=y&trans_lang=11&num=10`;
  const directUrl = `https://krdict.korean.go.kr/api/search?${qs}`;
  const proxyUrl = `${base}/krdict/api/search?${qs}`;
  const res = await fetchDualPath(directUrl, proxyUrl, {}, {
    directTimeoutMs: 7500,
    proxyTimeoutMs: 11500,
  });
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
    const posTags = parseKoreanPosTags({
      term: word,
      rawPosStrings: [rawPos, pos].filter(Boolean) as string[],
    });

    const meta: KoMeta = {
      baseForm: word,
      actualPronunciation,
      hanja,
      pos: posTagsToLegacyMetaString(posTags) || pos,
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
      pos: posTags.length > 0 ? posTags : undefined,
      meta,
    };
  });
}

interface ParsedYoudaoKo {
  term: string;
  zhMeanings: string[];
  pos?: string;
  posList: string[];
  audioUrl?: string;
  examples: LookupExample[];
}

async function fetchYoudaoKo(query: string, base: string): Promise<ParsedYoudaoKo | null> {
  const url = `${base}/youdao/jsonapi?le=ko&q=${encodeURIComponent(query)}`;
  const res = await fetchResilient(url, {}, 8500, 1);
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
  const posList: string[] = [];
  const examples: LookupExample[] = [];

  for (const group of kc?.word?.[0]?.trs ?? []) {
    if (group.pos) {
      if (!pos) pos = group.pos;
      if (!posList.includes(group.pos)) posList.push(group.pos);
    }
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
    posList,
    audioUrl,
    examples,
  };
}

interface ParsedWiktionaryKo {
  term: string;
  hanja?: string;
  pronunciation?: string;
  pos?: string;
  wikiEntries: Array<{ partOfSpeech?: string }>;
  enDefs: string[];
}

async function fetchWiktionaryKo(query: string, base: string): Promise<ParsedWiktionaryKo | null> {
  const slug = encodeURIComponent(query);
  const directUrl = `https://freedictionaryapi.com/api/v1/entries/ko/${slug}`;
  const proxyUrl = `${base}/wiktionary/api/v1/entries/ko/${slug}`;
  const res = await fetchDualPath(directUrl, proxyUrl, {}, {
    directTimeoutMs: 6500,
    proxyTimeoutMs: 8500,
    staggerRaceMs: 2200,
  });
  if (res.status === 404) return null;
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
    wikiEntries: (data.entries ?? []).map((e) => ({ partOfSpeech: e.partOfSpeech })),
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
        ? formatShortFetchError(krRes.reason)
        : '未收录';
    statuses.push({ name: '国立国语院', ok: false, error: krErr });

    // KrDict failed or had no entry: fall back seamlessly to Youdao + Wiktionary
    let wiki: ParsedWiktionaryKo | null = null;
    try {
      wiki = await fetchWiktionaryKo(query, base);
      if (wiki || !youdao) {
        statuses.push({ name: 'Wiktionary', ok: Boolean(wiki), error: wiki ? undefined : '未收录' });
      }
    } catch (e) {
      if (!youdao) {
        statuses.push({ name: 'Wiktionary', ok: false, error: formatShortFetchError(e) });
      }
    }
    statuses.push({ name: '有道韩汉', ok: Boolean(youdao), error: youdao ? undefined : '未收录' });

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
    statuses.push({ name: '有道韩汉', ok: Boolean(youdao), error: youdao ? undefined : '未收录' });
  } else {
    statuses.push({ name: '有道韩汉', ok: false, error: formatShortFetchError(youdaoRes.reason) });
  }

  let wiki: ParsedWiktionaryKo | null = null;
  if (wikiRes.status === 'fulfilled') {
    wiki = wikiRes.value;
    if (wiki || !youdao) {
      statuses.push({ name: 'Wiktionary', ok: Boolean(wiki), error: wiki ? undefined : '未收录' });
    }
  } else if (!youdao) {
    statuses.push({ name: 'Wiktionary', ok: false, error: formatShortFetchError(wikiRes.reason) });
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
  const posTags = parseKoreanPosTags({
    term,
    rawPosStrings: youdao?.posList,
    wikiEntries: wiki?.wikiEntries,
  });
  const meta: KoMeta = {
    baseForm: term,
    actualPronunciation: wiki?.pronunciation,
    hanja: wiki?.hanja,
    pos: posTagsToLegacyMetaString(posTags) || wiki?.pos || youdao?.pos,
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
    pos: posTags.length > 0 ? posTags : undefined,
    meta,
  };
}

interface ZhToKoCandidate {
  term: string;
  pos?: string;
  nuance?: string;
  sourceName: string;
  examples: LookupExample[];
}

function parseKoreanCandidateLine(
  rawLine: string,
  pos: string | undefined,
  sourceName: string,
  lineExamples: LookupExample[],
): ZhToKoCandidate[] {
  const cleaned = stripHtmlTags(rawLine)
    .replace(/\[[^\]]+\]/g, '') // 습관[버릇]이 되다 -> 습관이 되다
    .replace(/…+/g, '')
    .trim();
  if (!cleaned) return [];

  const parts = cleaned.split(/[.。;；,，/]+/);
  const out: ZhToKoCandidate[] = [];
  for (const part of parts) {
    let text = part.trim();
    if (!text) continue;

    let nuance: string | undefined;
    const parenMatch = text.match(/^[（(]([^）)]+)[）)]\s*(.+)$/);
    if (parenMatch) {
      nuance = parenMatch[1].trim();
      text = parenMatch[2].trim();
    }

    text = text
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/^[\s·•~-]+|[\s·•~-]+$/g, '')
      .trim();

    if (!text || text.length > 24 || !/[\uAC00-\uD7AF]/.test(text)) continue;
    out.push({ term: text, pos, nuance, sourceName, examples: lineExamples });
  }
  return out;
}

function pickKoreanExamples(term: string, pool: LookupExample[]): LookupExample[] {
  const stem = term.endsWith('하다') && term.length >= 3
    ? term.slice(0, -2)
    : term.endsWith('다') && term.length >= 2
      ? term.slice(0, -1)
      : term;
  const matched = pool.filter(
    (ex) => ex.sentence.includes(term) || (stem.length >= 2 && ex.sentence.includes(stem)),
  );
  return (matched.length > 0 ? matched : pool).slice(0, 2);
}

/**
 * Reverse lookup: Chinese -> Korean via Youdao Longchao-CK / CK / WebTrans,
 * enriched with KrDict (actual pronunciation, Hanja, TOPIK grade) or Wiktionary.
 */
export async function lookupZhToKorean(
  query: string,
  options: LookupOptions = {},
): Promise<{ results: LookupResult[]; statuses: SourceStatus[] }> {
  const base = resolveDictApiBase(options.dictProxyBaseUrl);
  const statuses: SourceStatus[] = [];

  let data: Record<string, unknown>;
  try {
    const url = `${base}/youdao/jsonapi?le=ko&q=${encodeURIComponent(query)}`;
    const res = await fetchResilient(url, {}, 8500, 1);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()) as Record<string, unknown>;
  } catch (err) {
    statuses.push({ name: '有道中韩', ok: false, error: formatShortFetchError(err) });
    return { results: [], statuses };
  }

  const candidates: ZhToKoCandidate[] = [];
  const seen = new Set<string>();
  const globalExamples: LookupExample[] = [];

  const pushCandidate = (c: ZhToKoCandidate) => {
    const key = c.term.replace(/\s+/g, '');
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(c);
  };

  // 1. Longchao-CK (《龙朝中韩词典》): clean POS, Korean expressions & sentence pairs
  const longchao = data['longchao-ck'] as {
    dataList?: Array<{
      pos?: string;
      meanings?: {
        sense?: Array<{
          pos?: string;
          trs?: Array<{
            pos?: string;
            tr?: string;
            sentences?: Array<{ ko?: string; cn?: string }>;
          }>;
        }>;
      };
    }>;
  } | undefined;

  for (const dl of longchao?.dataList ?? []) {
    for (const s of dl.meanings?.sense ?? []) {
      for (const tr of s.trs ?? []) {
        const pos = tr.pos || s.pos || dl.pos;
        const lineEx: LookupExample[] = [];
        for (const sent of tr.sentences ?? []) {
          if (sent.ko && /[\uAC00-\uD7AF]/.test(sent.ko)) {
            const ex: LookupExample = {
              sentence: stripHtmlTags(sent.ko),
              translation: sent.cn ? stripHtmlTags(sent.cn) : undefined,
              source: '龙朝中韩',
            };
            lineEx.push(ex);
            if (globalExamples.length < 8 && !globalExamples.some((g) => g.sentence === ex.sentence)) {
              globalExamples.push(ex);
            }
          }
        }
        if (tr.tr) {
          for (const cand of parseKoreanCandidateLine(tr.tr, pos, '龙朝中韩', lineEx)) {
            pushCandidate(cand);
          }
        }
      }
    }
  }

  // 2. Modern CK (现代韩中中韩词典)
  const ck = data.ck as {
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

  const flattenStr = (v?: string[] | string): string =>
    Array.isArray(v) ? v.join('') : typeof v === 'string' ? v : '';

  for (const group of ck?.word?.[0]?.trs ?? []) {
    const pos = group.pos;
    for (const tr of group.tr ?? []) {
      const lineEx: LookupExample[] = [];
      for (const exItem of tr.exam?.i ?? []) {
        const koSent = stripHtmlTags(flattenStr(exItem.n?.l?.i));
        const zhSent = stripHtmlTags(flattenStr(exItem.f?.l?.i));
        if (koSent && /[\uAC00-\uD7AF]/.test(koSent)) {
          const ex: LookupExample = {
            sentence: koSent,
            translation: zhSent || undefined,
            source: '有道中韩',
          };
          lineEx.push(ex);
          if (globalExamples.length < 8 && !globalExamples.some((g) => g.sentence === ex.sentence)) {
            globalExamples.push(ex);
          }
        }
      }
      for (const line of tr.l?.i ?? []) {
        for (const cand of parseKoreanCandidateLine(String(line), pos, '有道中韩', lineEx)) {
          pushCandidate(cand);
        }
      }
    }
  }

  // 3. Fallback to web_trans (great for phrases like 好久不见 -> 오랜만이다)
  if (candidates.length === 0) {
    const webTrans = data.web_trans as {
      'web-translation'?: Array<{
        '@same'?: string;
        trans?: Array<{ value?: string }>;
      }>;
    } | undefined;
    const wtList = webTrans?.['web-translation'] ?? [];
    const exactWt = wtList.find((w) => w['@same'] === 'true') ?? wtList[0];
    for (const t of exactWt?.trans?.slice(0, 4) ?? []) {
      if (t.value) {
        for (const cand of parseKoreanCandidateLine(t.value, undefined, '有道中韩', [])) {
          pushCandidate(cand);
        }
      }
    }
  }

  // 4. Bilingual sentences (SWAPPED: sentence-translation is Korean, sentence is Chinese!)
  const blng = data.blng_sents_part as {
    'sentence-pair'?: Array<{ sentence?: string; 'sentence-translation'?: string }>;
  } | undefined;
  for (const sp of blng?.['sentence-pair'] ?? []) {
    const koSent = sp['sentence-translation'] ? stripHtmlTags(sp['sentence-translation']) : '';
    const zhSent = sp.sentence ? stripHtmlTags(sp.sentence) : undefined;
    if (koSent && /[\uAC00-\uD7AF]/.test(koSent) && globalExamples.length < 8) {
      if (!globalExamples.some((g) => g.sentence === koSent)) {
        globalExamples.push({ sentence: koSent, translation: zhSent, source: '双语例句' });
      }
    }
  }

  if (candidates.length === 0) {
    statuses.push({ name: '有道中韩', ok: false, error: '无直接匹配' });
    return { results: [], statuses };
  }

  statuses.push({ name: '有道中韩', ok: true });

  const selected = candidates.slice(0, 4);
  const apiKey = options.krdictApiKey?.trim();

  // Enrich top 2 single-word candidates gently so KrDict isn't congested by simultaneous requests
  const enrichTargets = selected.slice(0, 2);
  let krdictEnrichedAny = false;

  const enrichResults = await Promise.allSettled(
    enrichTargets.map(async (cand) => {
      if (cand.term.includes(' ') || cand.term.length > 10) return null;
      if (apiKey) {
        const list = await fetchKrDictKo(cand.term, apiKey, base);
        return (
          list.find((r) => r.term === cand.term) ??
          list.find((r) => r.term.replace(/-/g, '') === cand.term) ??
          list[0] ??
          null
        );
      }
      const wiki = await fetchWiktionaryKo(cand.term, base);
      return wiki;
    }),
  );

  const results: LookupResult[] = selected.map((cand, idx) => {
    const settled = idx < enrichResults.length ? enrichResults[idx] : null;
    const krItem =
      apiKey && settled && settled.status === 'fulfilled' && settled.value && 'meta' in settled.value
        ? (settled.value as LookupResult)
        : null;
    const wikiItem =
      !apiKey && settled && settled.status === 'fulfilled' && settled.value && !('meta' in settled.value)
        ? (settled.value as ParsedWiktionaryKo)
        : null;

    if (krItem) krdictEnrichedAny = true;

    const krMeta = krItem ? (krItem.meta as KoMeta) : null;
    const sources = [cand.sourceName];
    if (krItem) sources.push('国立国语院');
    else if (wikiItem) sources.push('Wiktionary');

    const badges = ['中→韩', ...(krItem?.badges ?? [])];
    const nuanceNote = cand.nuance ? `语境：${cand.nuance}` : undefined;
    const meaningParts: string[] = [query.trim()];
    if (krItem?.meaning && !krItem.meaning.includes(query.trim())) {
      meaningParts.push(krItem.meaning.split('；').slice(0, 2).join('；'));
    }

    const secondaryMeanings = [
      ...(nuanceNote ? [nuanceNote] : []),
      ...(krItem?.secondaryMeanings?.slice(0, 2) ?? wikiItem?.enDefs.slice(0, 2) ?? []),
    ];

    const parsedPos = parseKoreanPosTags({
      term: cand.term,
      rawPosStrings: [krMeta?.pos, cand.pos, wikiItem?.pos].filter(Boolean) as string[],
      wikiEntries: wikiItem?.wikiEntries,
    });
    const mergedPos = mergePosLists(krItem?.pos, parsedPos);

    const meta: KoMeta = {
      baseForm: krMeta?.baseForm || cand.term,
      actualPronunciation: krMeta?.actualPronunciation || wikiItem?.pronunciation,
      hanja: krMeta?.hanja || wikiItem?.hanja,
      pos: posTagsToLegacyMetaString(mergedPos) || krMeta?.pos || cand.pos || wikiItem?.pos,
    };

    const exPool = [...cand.examples, ...globalExamples];

    return {
      id: `zh2ko-${cand.term}-${idx}`,
      lang: 'ko',
      term: cand.term,
      meaning: meaningParts.join('；'),
      secondaryMeanings: secondaryMeanings.length > 0 ? secondaryMeanings : undefined,
      audioUrls: [`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(cand.term)}&le=ko`],
      examples: pickKoreanExamples(cand.term, exPool),
      sources,
      common: krItem?.common,
      badges,
      pos: mergedPos.length > 0 ? mergedPos : undefined,
      meta,
    };
  });

  if (apiKey) {
    statuses.push({ name: '国立国语院', ok: krdictEnrichedAny, error: krdictEnrichedAny ? undefined : '未补全' });
  }

  return { results, statuses };
}
