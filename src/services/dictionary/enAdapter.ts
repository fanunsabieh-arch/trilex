import type { EnMeta } from '../../types/vocab';
import { fetchWithTimeout, resolveDictApiBase, stripHtmlTags } from './http';
import type { LookupExample, LookupOptions, LookupResult, SourceStatus } from './types';

function inferRegister(text: string): EnMeta['register'] {
  if (/<正式>|formal/i.test(text)) return 'formal';
  if (/<俚>|slang/i.test(text)) return 'slang';
  if (/<口>|<非正式>|informal|casual/i.test(text)) return 'casual';
  if (/<书面>|literary|written/i.test(text)) return 'written';
  return 'neutral';
}

function normalizeIpa(phone?: string): string | undefined {
  if (!phone) return undefined;
  const cleaned = phone.trim().replace(/^\/+|\/+$/g, '');
  if (!cleaned) return undefined;
  return `/${cleaned}/`;
}

interface ParsedYoudaoEn {
  term: string;
  zhMeanings: string[];
  eeMeanings: string[];
  phonetic?: string;
  audioUrls: string[];
  collocations: string[];
  register: EnMeta['register'];
  nuance?: string;
  examples: LookupExample[];
  badges: string[];
}

async function fetchYoudaoEn(query: string, base: string): Promise<ParsedYoudaoEn | null> {
  const url = `${base}/youdao/jsonapi?q=${encodeURIComponent(query)}`;
  const res = await fetchWithTimeout(url, {}, 4000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as Record<string, unknown>;

  const ec = data.ec as {
    exam_type?: string[];
    word?: Array<{
      usphone?: string;
      ukphone?: string;
      usspeech?: string;
      ukspeech?: string;
      'return-phrase'?: { l?: { i?: string } };
      trs?: Array<{ tr?: Array<{ l?: { i?: string[] } }> }>;
    }>;
  } | undefined;

  const simple = data.simple as {
    word?: Array<{
      usphone?: string;
      ukphone?: string;
      usspeech?: string;
      ukspeech?: string;
      'return-phrase'?: string;
    }>;
  } | undefined;

  const ecWord = ec?.word?.[0];
  const simpleWord = simple?.word?.[0];

  const zhMeanings: string[] = [];
  if (ecWord?.trs) {
    for (const group of ecWord.trs) {
      for (const tr of group.tr ?? []) {
        const lines = tr.l?.i ?? [];
        for (const line of lines) {
          const clean = stripHtmlTags(String(line));
          if (clean && !zhMeanings.includes(clean)) zhMeanings.push(clean);
        }
      }
    }
  }

  // Fallback to web_trans if ec has no definitions
  if (zhMeanings.length === 0) {
    const webTrans = data.web_trans as {
      'web-translation'?: Array<{ trans?: Array<{ value?: string }> }>;
    } | undefined;
    const firstWeb = webTrans?.['web-translation']?.[0]?.trans ?? [];
    for (const t of firstWeb.slice(0, 3)) {
      if (t.value) zhMeanings.push(stripHtmlTags(t.value));
    }
  }

  // English-English definitions (WordNet ee)
  const eeMeanings: string[] = [];
  const synonyms: string[] = [];
  const ee = data.ee as {
    word?: {
      trs?: Array<{
        pos?: string;
        tr?: Array<{
          l?: { i?: string };
          'similar-words'?: Array<{ similar?: string }>;
        }>;
      }>;
    };
  } | undefined;
  for (const group of ee?.word?.trs ?? []) {
    const pos = group.pos ? `${group.pos} ` : '';
    for (const tr of group.tr ?? []) {
      if (tr.l?.i && eeMeanings.length < 4) {
        eeMeanings.push(`${pos}${stripHtmlTags(tr.l.i)}`);
      }
      for (const sw of tr['similar-words'] ?? []) {
        if (sw.similar && synonyms.length < 5 && !synonyms.includes(sw.similar)) {
          synonyms.push(sw.similar);
        }
      }
    }
  }

  // Phonetic & real pronunciation audio
  const usPhone = ecWord?.usphone || simpleWord?.usphone;
  const ukPhone = ecWord?.ukphone || simpleWord?.ukphone;
  const phonetic = normalizeIpa(usPhone || ukPhone);

  const audioUrls: string[] = [];
  const usSpeech = ecWord?.usspeech || simpleWord?.usspeech;
  const ukSpeech = ecWord?.ukspeech || simpleWord?.ukspeech;
  if (usSpeech) {
    audioUrls.push(`https://dict.youdao.com/dictvoice?audio=${usSpeech}`);
  } else {
    audioUrls.push(`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(query)}&type=2`);
  }
  if (ukSpeech) {
    audioUrls.push(`https://dict.youdao.com/dictvoice?audio=${ukSpeech}`);
  }

  // Collocations from phrs
  const collocations: string[] = [];
  const phrs = data.phrs as {
    phrs?: Array<{ phr?: { headword?: { l?: { i?: string } } } }>;
  } | undefined;
  for (const p of phrs?.phrs ?? []) {
    const hw = p.phr?.headword?.l?.i;
    if (hw && collocations.length < 6) {
      const clean = stripHtmlTags(hw);
      if (clean && !collocations.includes(clean)) collocations.push(clean);
    }
  }

  // Examples from expand_ec & blng_sents_part
  const examples: LookupExample[] = [];
  const expandEc = data.expand_ec as {
    word?: Array<{
      transList?: Array<{
        content?: {
          sents?: Array<{ sentOrig?: string; sentTrans?: string; source?: string }>;
        };
      }>;
    }>;
  } | undefined;
  for (const tl of expandEc?.word?.[0]?.transList ?? []) {
    for (const s of tl.content?.sents ?? []) {
      if (s.sentOrig && examples.length < 3) {
        examples.push({
          sentence: stripHtmlTags(s.sentOrig),
          translation: s.sentTrans ? stripHtmlTags(s.sentTrans) : undefined,
          source: s.source ? stripHtmlTags(s.source) : '有道词典',
        });
      }
    }
  }

  const blng = data.blng_sents_part as {
    'sentence-pair'?: Array<{ sentence?: string; 'sentence-translation'?: string }>;
  } | undefined;
  for (const sp of blng?.['sentence-pair'] ?? []) {
    if (sp.sentence && examples.length < 3) {
      const sent = stripHtmlTags(sp.sentence);
      if (!examples.some((e) => e.sentence === sent)) {
        examples.push({
          sentence: sent,
          translation: sp['sentence-translation'] ? stripHtmlTags(sp['sentence-translation']) : undefined,
          source: '双语例句',
        });
      }
    }
  }

  if (zhMeanings.length === 0 && eeMeanings.length === 0) {
    return null;
  }

  const combinedText = zhMeanings.join(' ');
  const register = inferRegister(combinedText);
  const nuance =
    synonyms.length > 0 ? `近义词：${synonyms.join(', ')}` : undefined;

  const returnPhrase =
    ecWord?.['return-phrase']?.l?.i || simpleWord?.['return-phrase'] || query.trim();

  return {
    term: returnPhrase,
    zhMeanings,
    eeMeanings,
    phonetic,
    audioUrls,
    collocations,
    register,
    nuance,
    examples,
    badges: (ec?.exam_type ?? []).slice(0, 4),
  };
}

interface ParsedFreeDict {
  term: string;
  phonetic?: string;
  audioUrls: string[];
  eeMeanings: string[];
  examples: LookupExample[];
  synonyms: string[];
}

async function fetchFreeDictEn(query: string, base: string): Promise<ParsedFreeDict | null> {
  const url = `${base}/freedict/api/v2/entries/en/${encodeURIComponent(query)}`;
  const res = await fetchWithTimeout(url, {}, 4000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const arr = (await res.json()) as Array<{
    word?: string;
    phonetic?: string;
    phonetics?: Array<{ text?: string; audio?: string }>;
    meanings?: Array<{
      partOfSpeech?: string;
      synonyms?: string[];
      definitions?: Array<{ definition?: string; example?: string }>;
    }>;
  }>;

  if (!Array.isArray(arr) || arr.length === 0) return null;
  const entry = arr[0];

  const audioUrls: string[] = [];
  let phonetic = normalizeIpa(entry.phonetic);
  for (const ph of entry.phonetics ?? []) {
    if (!phonetic && ph.text) phonetic = normalizeIpa(ph.text);
    if (ph.audio && !audioUrls.includes(ph.audio)) {
      audioUrls.push(ph.audio.startsWith('//') ? `https:${ph.audio}` : ph.audio);
    }
  }

  const eeMeanings: string[] = [];
  const examples: LookupExample[] = [];
  const synonyms: string[] = [];

  for (const m of entry.meanings ?? []) {
    const pos = m.partOfSpeech ? `${m.partOfSpeech}. ` : '';
    for (const s of m.synonyms ?? []) {
      if (synonyms.length < 5 && !synonyms.includes(s)) synonyms.push(s);
    }
    for (const def of m.definitions ?? []) {
      if (def.definition && eeMeanings.length < 4) {
        eeMeanings.push(`${pos}${def.definition}`);
      }
      if (def.example && examples.length < 3) {
        examples.push({ sentence: def.example, source: 'FreeDict' });
      }
    }
  }

  return {
    term: entry.word || query.trim(),
    phonetic,
    audioUrls,
    eeMeanings,
    examples,
    synonyms,
  };
}

export async function lookupEnglish(
  query: string,
  options: LookupOptions = {},
): Promise<{ results: LookupResult[]; statuses: SourceStatus[] }> {
  const base = resolveDictApiBase(options.dictProxyBaseUrl);
  const statuses: SourceStatus[] = [];

  const [youdaoRes, freeDictRes] = await Promise.allSettled([
    fetchYoudaoEn(query, base),
    fetchFreeDictEn(query, base),
  ]);

  let youdao: ParsedYoudaoEn | null = null;
  if (youdaoRes.status === 'fulfilled') {
    youdao = youdaoRes.value;
    statuses.push({ name: '有道词典', ok: Boolean(youdao) });
  } else {
    statuses.push({ name: '有道词典', ok: false, error: String(youdaoRes.reason) });
  }

  let freeDict: ParsedFreeDict | null = null;
  if (freeDictRes.status === 'fulfilled') {
    freeDict = freeDictRes.value;
    statuses.push({ name: 'FreeDict', ok: Boolean(freeDict) });
  } else {
    statuses.push({ name: 'FreeDict', ok: false, error: String(freeDictRes.reason) });
  }

  if (!youdao && !freeDict) {
    return { results: [], statuses };
  }

  const sources: string[] = [];
  if (youdao) sources.push('有道词典');
  if (freeDict) sources.push('FreeDict');

  const audioUrls = Array.from(
    new Set([...(freeDict?.audioUrls ?? []), ...(youdao?.audioUrls ?? [])]),
  );

  const secondaryMeanings = Array.from(
    new Set([...(freeDict?.eeMeanings ?? []), ...(youdao?.eeMeanings ?? [])]),
  ).slice(0, 4);

  const examples: LookupExample[] = [];
  for (const ex of [...(youdao?.examples ?? []), ...(freeDict?.examples ?? [])]) {
    if (!examples.some((e) => e.sentence === ex.sentence) && examples.length < 3) {
      examples.push(ex);
    }
  }

  const primaryMeaning =
    youdao && youdao.zhMeanings.length > 0
      ? youdao.zhMeanings.slice(0, 3).join('；')
      : freeDict?.eeMeanings[0] ?? '';

  const nuance =
    youdao?.nuance ??
    (freeDict && freeDict.synonyms.length > 0
      ? `近义词：${freeDict.synonyms.join(', ')}`
      : undefined);

  const meta: EnMeta = {
    phonetic: freeDict?.phonetic || youdao?.phonetic,
    collocations: youdao?.collocations ?? [],
    register: youdao?.register ?? 'neutral',
    nuance,
  };

  const result: LookupResult = {
    id: `en-${(youdao?.term || freeDict?.term || query).toLowerCase()}`,
    lang: 'en',
    term: youdao?.term || freeDict?.term || query.trim(),
    meaning: primaryMeaning,
    secondaryMeanings,
    audioUrls,
    examples,
    sources,
    common: (youdao?.badges.length ?? 0) > 0,
    badges: youdao?.badges,
    meta,
  };

  return { results: [result], statuses };
}
