import type { KoMeta } from '../../types/vocab';
import { fetchWithTimeout, resolveDictApiBase, stripHtmlTags } from './http';
import type { LookupExample, LookupOptions, LookupResult, SourceStatus } from './types';

function xmlText(parent: Element, tagName: string): string {
  return parent.getElementsByTagName(tagName)[0]?.textContent?.trim() ?? '';
}

async function fetchKrDictKo(
  query: string,
  apiKey: string,
  base: string,
): Promise<LookupResult[]> {
  const url = `${base}/krdict/api/search?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&translated=y&trans_lang=11&num=6`;
  const res = await fetchWithTimeout(url, {}, 4000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xmlTextBody = await res.text();

  const doc = new DOMParser().parseFromString(xmlTextBody, 'text/xml');
  const errorNode = doc.getElementsByTagName('error')[0];
  if (errorNode) {
    throw new Error(xmlText(errorNode, 'message') || 'KrDict API Error');
  }

  const items = Array.from(doc.getElementsByTagName('item'));
  return items.slice(0, 5).map((el, idx) => {
    const word = xmlText(el, 'word') || query.trim();
    const origin = xmlText(el, 'origin') || undefined;
    const pos = xmlText(el, 'pos') || undefined;
    const pron = xmlText(el, 'pronunciation');
    const actualPronunciation = pron ? (pron.startsWith('[') ? pron : `[${pron}]`) : undefined;

    const senses = Array.from(el.getElementsByTagName('sense'));
    const zhList: string[] = [];
    const koDefs: string[] = [];

    for (const s of senses.slice(0, 3)) {
      const trans = s.getElementsByTagName('translation')[0];
      if (trans) {
        const tw = xmlText(trans, 'trans_word');
        const td = xmlText(trans, 'trans_dfn');
        if (tw) zhList.push(tw);
        else if (td) zhList.push(td);
      }
      const def = xmlText(s, 'definition');
      if (def) koDefs.push(def);
    }

    const meta: KoMeta = {
      baseForm: word,
      actualPronunciation,
      hanja: origin && /[\u4E00-\u9FFF]/.test(origin) ? origin : undefined,
      pos,
    };

    return {
      id: `ko-krdict-${word}-${idx}`,
      lang: 'ko',
      term: word,
      meaning: zhList.join('；') || koDefs[0] || '',
      secondaryMeanings: koDefs,
      audioUrls: [`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(word)}&le=ko`],
      examples: [],
      sources: ['国立国语院'],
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

  // Prefer Hangul phonetic transcription if present, else IPA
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

  // 1. If user configured National Institute of Korean Language (KrDict) API Key, try it first!
  const apiKey = options.krdictApiKey?.trim();
  if (apiKey) {
    try {
      const krResults = await fetchKrDictKo(query, apiKey, base);
      statuses.push({ name: '国立国语院', ok: krResults.length > 0 });
      if (krResults.length > 0) {
        return { results: krResults, statuses };
      }
    } catch (err) {
      statuses.push({ name: '国立国语院', ok: false, error: String(err) });
    }
  }

  // 2. Fallback: Parallel Youdao KO-ZH + Wiktionary KO (for Hanja & pronunciation!)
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

  const result: LookupResult = {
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

  return { results: [result], statuses };
}
