import type { EnMeta } from '../../types/vocab';
import {
  parseEnglishPosTags,
  type CollinsPosEntryInput,
  type WiktionaryPosEntryInput,
} from '../../utils/posUtils';
import {
  fetchDualPath,
  fetchResilient,
  formatShortFetchError,
  resolveDictApiBase,
  stripHtmlTags,
} from './http';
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
  collinsPosEntries: CollinsPosEntryInput[];
}

async function fetchYoudaoEn(query: string, base: string): Promise<ParsedYoudaoEn | null> {
  const url = `${base}/youdao/jsonapi?q=${encodeURIComponent(query)}`;
  const res = await fetchResilient(url, {}, 8500, 1);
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

  // Extract Collins POS metadata (N-COUNT / N-UNCOUNT / N-VAR / V-T / V-I)
  const collinsPosEntries: CollinsPosEntryInput[] = [];
  const collins = data.collins as {
    collins_entries?: Array<{
      entries?: {
        entry?: Array<{
          tran_entry?: Array<{ pos_entry?: CollinsPosEntryInput }>;
        }>;
      };
    }>;
  } | undefined;
  for (const ce of collins?.collins_entries ?? []) {
    for (const ent of ce.entries?.entry ?? []) {
      for (const te of ent.tran_entry ?? []) {
        if (te.pos_entry && (te.pos_entry.pos || te.pos_entry.pos_tips)) {
          collinsPosEntries.push(te.pos_entry);
        }
      }
    }
  }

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
    collinsPosEntries,
  };
}

interface ParsedWiktionaryEn {
  term: string;
  phonetic?: string;
  audioUrls: string[];
  eeMeanings: string[];
  examples: LookupExample[];
  synonyms: string[];
  wikiPosEntries: WiktionaryPosEntryInput[];
}

/**
 * Secondary English dictionary via Wiktionary (freedictionaryapi.com),
 * which natively supports CORS and avoids api.dictionaryapi.dev's Cloudflare 403 challenge.
 */
async function fetchWiktionaryEn(query: string, base: string): Promise<ParsedWiktionaryEn | null> {
  const slug = encodeURIComponent(query.trim().toLowerCase());
  const directUrl = `https://freedictionaryapi.com/api/v1/entries/en/${slug}`;
  const proxyUrl = `${base}/wiktionary/api/v1/entries/en/${slug}`;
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
      senses?: Array<{
        definition?: string;
        tags?: string[];
        examples?: string[];
        synonyms?: string[];
      }>;
    }>;
  };

  if (!data.entries || data.entries.length === 0) return null;

  let phonetic: string | undefined;
  const eeMeanings: string[] = [];
  const examples: LookupExample[] = [];
  const synonyms: string[] = [];
  const wikiPosEntries: WiktionaryPosEntryInput[] = [];

  for (let i = 0; i < data.entries.length; i += 1) {
    const entry = data.entries[i];
    wikiPosEntries.push({
      partOfSpeech: entry.partOfSpeech,
      senses: entry.senses?.map((s) => ({ tags: s.tags, definition: s.definition })),
    });

    if (i >= 3) continue;
    if (!phonetic) {
      const usPron = entry.pronunciations?.find((p) =>
        p.tags?.some((t) => /american|us/i.test(t)),
      );
      const anyIpa = usPron ?? entry.pronunciations?.find((p) => p.type === 'ipa') ?? entry.pronunciations?.[0];
      if (anyIpa?.text) phonetic = normalizeIpa(anyIpa.text);
    }

    const pos = entry.partOfSpeech ? `${entry.partOfSpeech}. ` : '';
    for (const s of entry.senses ?? []) {
      if (s.definition && eeMeanings.length < 4) {
        eeMeanings.push(`${pos}${stripHtmlTags(s.definition)}`);
      }
      for (const ex of s.examples ?? []) {
        const cleanEx = stripHtmlTags(ex);
        if (cleanEx && examples.length < 3 && !examples.some((e) => e.sentence === cleanEx)) {
          examples.push({ sentence: cleanEx, source: 'Wiktionary' });
        }
      }
      for (const syn of s.synonyms ?? []) {
        if (syn && synonyms.length < 5 && !synonyms.includes(syn)) synonyms.push(syn);
      }
    }
  }

  if (eeMeanings.length === 0 && !phonetic) return null;

  return {
    term: data.word || query.trim(),
    phonetic,
    audioUrls: [],
    eeMeanings,
    examples,
    synonyms,
    wikiPosEntries,
  };
}

export async function lookupEnglish(
  query: string,
  options: LookupOptions = {},
): Promise<{ results: LookupResult[]; statuses: SourceStatus[] }> {
  const base = resolveDictApiBase(options.dictProxyBaseUrl);
  const statuses: SourceStatus[] = [];

  const [youdaoRes, wikiRes] = await Promise.allSettled([
    fetchYoudaoEn(query, base),
    fetchWiktionaryEn(query, base),
  ]);

  let youdao: ParsedYoudaoEn | null = null;
  if (youdaoRes.status === 'fulfilled') {
    youdao = youdaoRes.value;
    statuses.push({ name: '有道词典', ok: Boolean(youdao), error: youdao ? undefined : '未收录' });
  } else {
    statuses.push({ name: '有道词典', ok: false, error: formatShortFetchError(youdaoRes.reason) });
  }

  let wiki: ParsedWiktionaryEn | null = null;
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

  const sources: string[] = [];
  if (youdao) sources.push('有道词典');
  if (wiki) sources.push('Wiktionary');

  const audioUrls = Array.from(
    new Set([...(wiki?.audioUrls ?? []), ...(youdao?.audioUrls ?? [])]),
  );

  const secondaryMeanings = Array.from(
    new Set([...(wiki?.eeMeanings ?? []), ...(youdao?.eeMeanings ?? [])]),
  ).slice(0, 4);

  const examples: LookupExample[] = [];
  for (const ex of [...(youdao?.examples ?? []), ...(wiki?.examples ?? [])]) {
    if (!examples.some((e) => e.sentence === ex.sentence) && examples.length < 3) {
      examples.push(ex);
    }
  }

  const primaryMeaning =
    youdao && youdao.zhMeanings.length > 0
      ? youdao.zhMeanings.slice(0, 3).join('；')
      : wiki?.eeMeanings[0] ?? '';

  const nuance =
    youdao?.nuance ??
    (wiki && wiki.synonyms.length > 0
      ? `近义词：${wiki.synonyms.join(', ')}`
      : undefined);

  const meta: EnMeta = {
    phonetic: youdao?.phonetic || wiki?.phonetic,
    collocations: youdao?.collocations ?? [],
    register: youdao?.register ?? 'neutral',
    nuance,
  };

  const resolvedTerm = youdao?.term || wiki?.term || query.trim();
  const posTags = parseEnglishPosTags({
    term: resolvedTerm,
    zhMeanings: youdao?.zhMeanings,
    eeMeanings: [...(youdao?.eeMeanings ?? []), ...(wiki?.eeMeanings ?? [])],
    collinsPosEntries: youdao?.collinsPosEntries,
    wikiEntries: wiki?.wikiPosEntries,
  });

  const result: LookupResult = {
    id: `en-${resolvedTerm.toLowerCase()}`,
    lang: 'en',
    term: resolvedTerm,
    meaning: primaryMeaning,
    secondaryMeanings,
    audioUrls,
    examples,
    sources,
    common: (youdao?.badges.length ?? 0) > 0,
    badges: youdao?.badges,
    pos: posTags.length > 0 ? posTags : undefined,
    meta,
  };

  return { results: [result], statuses };
}

interface ZhToEnCandidate {
  term: string;
  pos?: string;
  tran?: string;
  hasPos: boolean;
}

function extractCeTerm(items?: Array<string | { '#text'?: string }>): string {
  if (!Array.isArray(items)) return '';
  const raw = items
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof part['#text'] === 'string') {
        return part['#text'];
      }
      return '';
    })
    .join('');
  return stripHtmlTags(raw).replace(/\s+/g, ' ').trim();
}

function pickMatchingExamples(term: string, examples: LookupExample[]): LookupExample[] {
  const lower = term.toLowerCase();
  const root = lower.split(/\s+/)[0] ?? lower;
  const matched = examples.filter((ex) => {
    const s = ex.sentence.toLowerCase();
    return s.includes(lower) || (root.length >= 4 && s.includes(root.slice(0, -1)));
  });
  return (matched.length > 0 ? matched : examples).slice(0, 2);
}

/**
 * Reverse lookup: Chinese -> English via Youdao CE / CE_NEW / WebTrans,
 * then enriches top candidates with IPA phonetics, collocations, and US/UK audio.
 */
export async function lookupZhToEnglish(
  query: string,
  options: LookupOptions = {},
): Promise<{ results: LookupResult[]; statuses: SourceStatus[] }> {
  const base = resolveDictApiBase(options.dictProxyBaseUrl);
  const statuses: SourceStatus[] = [];

  let data: Record<string, unknown>;
  try {
    const url = `${base}/youdao/jsonapi?q=${encodeURIComponent(query)}`;
    const res = await fetchResilient(url, {}, 8500, 1);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()) as Record<string, unknown>;
  } catch (err) {
    statuses.push({ name: '有道汉英', ok: false, error: formatShortFetchError(err) });
    return { results: [], statuses };
  }

  const candidates: ZhToEnCandidate[] = [];
  const seen = new Set<string>();
  const addCandidate = (term: string, pos?: string, tran?: string) => {
    const clean = term.replace(/^[\s.,;:!?-]+|[\s.,;:!?-]+$/g, '').trim();
    if (!clean || clean.length > 64 || !/[A-Za-z]/.test(clean)) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ term: clean, pos, tran, hasPos: Boolean(pos) });
  };

  // 1. Primary structured Youdao CE entries
  const ce = data.ce as {
    word?: Array<{
      trs?: Array<{
        tr?: Array<{
          l?: {
            pos?: string;
            i?: Array<string | { '#text'?: string }>;
            '#tran'?: string;
          };
        }>;
      }>;
    }>;
  } | undefined;

  for (const group of ce?.word?.[0]?.trs ?? []) {
    for (const tr of group.tr ?? []) {
      const term = extractCeTerm(tr.l?.i);
      const pos = tr.l?.pos ? stripHtmlTags(tr.l.pos) : undefined;
      const tran = tr.l?.['#tran'] ? stripHtmlTags(tr.l['#tran']) : undefined;
      if (term) addCandidate(term, pos, tran);
    }
  }

  // 2. CE_NEW entries & bilingual examples
  const examples: LookupExample[] = [];
  const ceNew = data.ce_new as {
    word?: Array<{
      trs?: Array<{
        tr?: Array<{
          l?: { i?: string[] };
          exam?: Array<{
            i?: {
              f?: { l?: { i?: string } };
              n?: { l?: { i?: string } };
            };
          }>;
        }>;
      }>;
    }>;
  } | undefined;

  for (const group of ceNew?.word?.[0]?.trs ?? []) {
    for (const tr of group.tr ?? []) {
      for (const line of tr.l?.i ?? []) {
        const parts = stripHtmlTags(String(line)).split(/[;；:：]/);
        for (const p of parts) {
          if (candidates.length < 4) addCandidate(p);
        }
      }
      for (const ex of tr.exam ?? []) {
        const enSent = ex.i?.f?.l?.i ? stripHtmlTags(ex.i.f.l.i) : '';
        const zhSent = ex.i?.n?.l?.i ? stripHtmlTags(ex.i.n.l.i) : undefined;
        if (enSent && /[A-Za-z]/.test(enSent) && examples.length < 5) {
          examples.push({ sentence: enSent, translation: zhSent, source: '新汉英词典' });
        }
      }
    }
  }

  // 3. Fallback to web_trans (great for Chinese idioms/sentences like 今天天气真好)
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
      if (t.value) addCandidate(stripHtmlTags(t.value));
    }
  }

  // 4. Bilingual sentences (SWAPPED: sentence-translation is English, sentence is Chinese!)
  const blng = data.blng_sents_part as {
    'sentence-pair'?: Array<{ sentence?: string; 'sentence-translation'?: string }>;
  } | undefined;
  for (const sp of blng?.['sentence-pair'] ?? []) {
    const enSent = sp['sentence-translation'] ? stripHtmlTags(sp['sentence-translation']) : '';
    const zhSent = sp.sentence ? stripHtmlTags(sp.sentence) : undefined;
    if (enSent && /[A-Za-z]/.test(enSent) && examples.length < 6) {
      if (!examples.some((e) => e.sentence === enSent)) {
        examples.push({ sentence: enSent, translation: zhSent, source: '双语例句' });
      }
    }
  }

  if (candidates.length === 0) {
    statuses.push({ name: '有道汉英', ok: false, error: '无直接匹配' });
    return { results: [], statuses };
  }

  statuses.push({ name: '有道汉英', ok: true });

  // Rank candidates with POS first so crowdsourced typos without POS don't take top slots
  const ranked = [...candidates].sort((a, b) => Number(b.hasPos) - Number(a.hasPos)).slice(0, 4);

  // Enrich top 3 word/short-phrase candidates with IPA, collocations & real audio in parallel
  const enrichTargets = ranked.slice(0, 3);
  const enrichSettled = await Promise.allSettled(
    enrichTargets.map((cand) =>
      cand.term.split(/\s+/).length <= 4 ? fetchYoudaoEn(cand.term, base) : Promise.resolve(null),
    ),
  );

  const results: LookupResult[] = [];
  for (let i = 0; i < ranked.length; i++) {
    const cand = ranked[i];
    const settled = i < enrichSettled.length ? enrichSettled[i] : null;
    const enriched =
      settled && settled.status === 'fulfilled'
        ? settled.value
        : null;

    // Skip unverified entries without POS that fail English dictionary lookup when we already have good hits
    if (!cand.hasPos && !enriched && results.length >= 2) continue;

    const shortTran = cand.tran
      ? cand.tran
          .replace(/[；;。]+$/, '')
          .split(/[；;]/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 2)
          .join('；')
      : '';
    const posPrefix = cand.pos ? `${cand.pos} ` : '';
    const meaning = shortTran
      ? `${posPrefix}${shortTran}`
      : enriched?.zhMeanings.slice(0, 2).join('；') || `${posPrefix}${query.trim()}`;

    const audioUrls =
      enriched?.audioUrls.length
        ? enriched.audioUrls
        : [`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(cand.term)}&type=2`];

    const matchedExamples = pickMatchingExamples(cand.term, [
      ...examples,
      ...(enriched?.examples ?? []),
    ]);

    const badges = ['中→英', ...(enriched?.badges.slice(0, 2) ?? [])];
    const meta: EnMeta = {
      phonetic: enriched?.phonetic,
      collocations: enriched?.collocations ?? [],
      register: enriched?.register ?? inferRegister(cand.tran ?? ''),
      nuance: enriched?.nuance,
    };

    const resolvedTerm = enriched?.term || cand.term;
    const posTags = parseEnglishPosTags({
      term: resolvedTerm,
      zhMeanings: enriched?.zhMeanings?.length ? enriched.zhMeanings : [meaning],
      eeMeanings: enriched?.eeMeanings,
      collinsPosEntries: enriched?.collinsPosEntries,
      extraPos: cand.pos ? [cand.pos] : undefined,
    });

    results.push({
      id: `zh2en-${cand.term.toLowerCase()}-${i}`,
      lang: 'en',
      term: resolvedTerm,
      meaning,
      secondaryMeanings: enriched?.eeMeanings.slice(0, 2),
      audioUrls,
      examples: matchedExamples,
      sources: ['有道汉英'],
      common: (enriched?.badges.length ?? 0) > 0,
      badges,
      pos: posTags.length > 0 ? posTags : undefined,
      meta,
    });
  }

  return { results, statuses };
}
