import type { JaMeta } from '../../types/vocab';
import { formatPitchBadge, splitJapaneseMorae } from '../../utils/langUtils';
import {
  mergePosLists,
  parseJapanesePosString,
  parseJishoPosTags,
  parseJotobaPosTags,
  posTagsToLegacyMetaString,
} from '../../utils/posUtils';
import {
  fetchDualPath,
  fetchResilient,
  formatShortFetchError,
  resolveDictApiBase,
  stripHtmlTags,
} from './http';
import type { LookupExample, LookupOptions, LookupResult, SourceStatus } from './types';

interface JotobaPitchPart {
  part: string;
  high: boolean;
}

interface JotobaWord {
  reading?: {
    kana?: string;
    kanji?: string;
    furigana?: string;
  };
  common?: boolean;
  senses?: Array<{
    glosses?: string[];
    pos?: unknown[];
  }>;
  audio?: string;
  pitch?: JotobaPitchPart[];
}

/**
 * Derive Tokyo standard pitch accent kernel number (0, 1, 2, ...) from Jotoba's pitch segment array.
 */
function jotobaPitchToKernel(pitch?: JotobaPitchPart[]): string | undefined {
  if (!Array.isArray(pitch) || pitch.length === 0) return undefined;
  let moraOffset = 0;
  for (let i = 0; i < pitch.length; i++) {
    const seg = pitch[i];
    const segMorae = splitJapaneseMorae(seg.part).length;
    moraOffset += segMorae;
    const next = pitch[i + 1];
    if (seg.high && next && !next.high) {
      return formatPitchBadge(String(moraOffset));
    }
  }
  // If pitch stays high to the end without a downstep -> Heiban (0)
  if (pitch.some((p) => p.high)) {
    return formatPitchBadge('0');
  }
  return undefined;
}

function mapJotobaPos(posList?: unknown[]): string | undefined {
  if (!Array.isArray(posList) || posList.length === 0) return undefined;
  const tags = new Set<string>();

  for (const raw of posList) {
    if (typeof raw === 'string') {
      if (raw === 'Adverb') tags.add('副词');
      else if (raw === 'Expr') tags.add('惯用表达');
      else if (raw === 'Conjunction') tags.add('接续词');
      else if (raw === 'Interjection') tags.add('感叹词');
      continue;
    }
    if (raw && typeof raw === 'object') {
      const obj = raw as Record<string, unknown>;
      if ('Verb' in obj) {
        const v = obj.Verb;
        if (v === 'Ichidan') tags.add('一段动词');
        else if (v === 'Transitive') tags.add('他动词');
        else if (v === 'Intransitive') tags.add('自动词');
        else if (typeof v === 'string' && /Suru/i.test(v)) tags.add('サ变动词');
        else if (v && typeof v === 'object' && 'Godan' in (v as Record<string, unknown>)) {
          tags.add('五段动词');
        } else if (typeof v === 'string' && /Godan/i.test(v)) {
          tags.add('五段动词');
        }
      }
      if ('Adjective' in obj) {
        const a = obj.Adjective;
        if (a === 'Na') tags.add('ナ形容词');
        else if (a === 'I' || a === 'Ii') tags.add('イ形容词');
        else if (a === 'No') tags.add('の形容词');
      }
      if ('Noun' in obj) {
        tags.add('名词');
      }
    }
  }

  return tags.size > 0 ? Array.from(tags).slice(0, 3).join(' / ') : undefined;
}

interface ParsedYoudaoJa {
  term: string;
  reading?: string;
  zhMeanings: string[];
  fromCoreDict: boolean;
  pitch?: string;
  pos?: string;
  posList: string[];
  audioUrl?: string;
  examples: LookupExample[];
}

async function fetchYoudaoJa(query: string, base: string): Promise<ParsedYoudaoJa | null> {
  const url = `${base}/youdao/jsonapi?le=jap&q=${encodeURIComponent(query)}`;
  const res = await fetchResilient(url, {}, 8500, 1);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as Record<string, unknown>;

  const jc = data.jc as {
    word?: Array<{
      phonesup?: string;
      origin?: string;
      speech?: string;
      'return-phrase'?: { l?: { i?: string } };
      trs?: Array<{
        pos?: string;
        tr?: Array<{ l?: { i?: string[] } }>;
      }>;
    }>;
  } | undefined;

  const newjc = data.newjc as {
    word?: Array<{
      trs?: Array<{
        pos?: string;
        tr?: Array<{ l?: { i?: string[] } }>;
      }>;
    }>;
  } | undefined;

  const jcWord = jc?.word?.[0];
  const zhMeanings: string[] = [];
  let pos: string | undefined;
  const posList: string[] = [];

  const extractTrs = (
    trs?: Array<{ pos?: string; tr?: Array<{ l?: { i?: string[] } }> }>,
  ) => {
    for (const group of trs ?? []) {
      if (group.pos) {
        if (!pos) pos = group.pos;
        if (!posList.includes(group.pos)) posList.push(group.pos);
      }
      for (const tr of group.tr ?? []) {
        for (const line of tr.l?.i ?? []) {
          const clean = stripHtmlTags(String(line));
          if (clean && !zhMeanings.includes(clean)) zhMeanings.push(clean);
        }
      }
    }
  };

  extractTrs(jcWord?.trs);
  if (zhMeanings.length === 0) extractTrs(newjc?.word?.[0]?.trs);
  const fromCoreDict = zhMeanings.length > 0;

  if (zhMeanings.length === 0) {
    const webTrans = data.web_trans as {
      'web-translation'?: Array<{ trans?: Array<{ value?: string }> }>;
    } | undefined;
    for (const t of webTrans?.['web-translation']?.[0]?.trans?.slice(0, 3) ?? []) {
      if (t.value) zhMeanings.push(stripHtmlTags(t.value));
    }
  }

  const examples: LookupExample[] = [];
  const blng = data.blng_sents_part as {
    'sentence-pair'?: Array<{ sentence?: string; 'sentence-translation'?: string }>;
  } | undefined;
  for (const sp of blng?.['sentence-pair'] ?? []) {
    if (sp.sentence && examples.length < 3) {
      examples.push({
        sentence: stripHtmlTags(sp.sentence),
        translation: sp['sentence-translation'] ? stripHtmlTags(sp['sentence-translation']) : undefined,
        source: '有道日汉',
      });
    }
  }

  if (zhMeanings.length === 0) return null;

  const speech = jcWord?.speech;
  const audioUrl = speech ? `https://dict.youdao.com/dictvoice?audio=${speech}` : undefined;

  return {
    term: jcWord?.origin || query.trim(),
    reading: jcWord?.['return-phrase']?.l?.i,
    zhMeanings,
    fromCoreDict,
    pitch: jcWord?.phonesup ? formatPitchBadge(jcWord.phonesup) : undefined,
    pos,
    posList,
    audioUrl,
    examples,
  };
}

async function fetchJotobaJa(query: string, base: string): Promise<LookupResult[]> {
  const directUrl = 'https://jotoba.de/api/search/words';
  const proxyUrl = `${base}/jotoba/api/search/words`;
  const res = await fetchDualPath(
    directUrl,
    proxyUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, language: 'English', no_english: false }),
    },
    { directTimeoutMs: 7500, proxyTimeoutMs: 9500, staggerRaceMs: 2600 },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { words?: JotobaWord[] };
  const words = data.words ?? [];

  return words.slice(0, 6).map((w, idx) => {
    const kanji = w.reading?.kanji?.trim() || undefined;
    const kana = w.reading?.kana?.trim() || '';
    const term = kanji || kana || query.trim();
    const pitchAccent = jotobaPitchToKernel(w.pitch);
    const firstSense = w.senses?.[0];
    const posTags = parseJotobaPosTags(w.senses, term);
    const pos = posTagsToLegacyMetaString(posTags) || mapJotobaPos(firstSense?.pos);

    const enGlosses = (w.senses ?? [])
      .slice(0, 3)
      .map((s) => (s.glosses ?? []).slice(0, 3).join('; '))
      .filter(Boolean);

    const audioUrls: string[] = [];
    if (w.audio) {
      audioUrls.push(w.audio.startsWith('http') ? w.audio : `https://jotoba.de${w.audio}`);
    }

    const meta: JaMeta = {
      kanji,
      reading: kana,
      pitchAccent,
      pos,
    };

    return {
      id: `ja-jotoba-${term}-${kana}-${idx}`,
      lang: 'ja',
      term,
      meaning: '', // Filled via Youdao JA-ZH merge, falls back to English gloss if needed
      secondaryMeanings: enGlosses,
      audioUrls,
      examples: [],
      sources: ['Jotoba'],
      common: Boolean(w.common),
      badges: w.common ? ['常用词'] : undefined,
      pos: posTags.length > 0 ? posTags : undefined,
      meta,
    };
  });
}

async function fetchJishoJa(query: string, base: string): Promise<LookupResult[]> {
  const url = `${base}/jisho/api/v1/search/words?keyword=${encodeURIComponent(query)}`;
  const res = await fetchResilient(url, {}, 7000, 0);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as {
    data?: Array<{
      is_common?: boolean;
      jlpt?: string[];
      japanese?: Array<{ word?: string; reading?: string }>;
      senses?: Array<{
        english_definitions?: string[];
        parts_of_speech?: string[];
      }>;
    }>;
  };

  return (data.data ?? []).slice(0, 6).map((entry, idx) => {
    const jp = entry.japanese?.[0];
    const kanji = jp?.word?.trim() || undefined;
    const kana = jp?.reading?.trim() || '';
    const term = kanji || kana || query.trim();
    const posTags = parseJishoPosTags(entry.senses, term);
    const posRaw =
      posTagsToLegacyMetaString(posTags) ||
      entry.senses?.[0]?.parts_of_speech?.slice(0, 2).join(' / ');
    const enGlosses = (entry.senses ?? [])
      .slice(0, 3)
      .map((s) => (s.english_definitions ?? []).slice(0, 3).join('; '))
      .filter(Boolean);

    const badges: string[] = [];
    if (entry.is_common) badges.push('常用词');
    if (entry.jlpt?.[0]) badges.push(entry.jlpt[0].toUpperCase().replace('JLPT-', ''));

    const meta: JaMeta = {
      kanji,
      reading: kana,
      pos: posRaw,
    };

    return {
      id: `ja-jisho-${term}-${kana}-${idx}`,
      lang: 'ja',
      term,
      meaning: '',
      secondaryMeanings: enGlosses,
      audioUrls: [],
      examples: [],
      sources: ['Jisho'],
      common: Boolean(entry.is_common),
      badges: badges.length > 0 ? badges : undefined,
      pos: posTags.length > 0 ? posTags : undefined,
      meta,
    };
  });
}

export async function lookupJapanese(
  query: string,
  options: LookupOptions = {},
): Promise<{ results: LookupResult[]; statuses: SourceStatus[] }> {
  const base = resolveDictApiBase(options.dictProxyBaseUrl);
  const statuses: SourceStatus[] = [];

  const [jotobaRes, youdaoRes] = await Promise.allSettled([
    fetchJotobaJa(query, base),
    fetchYoudaoJa(query, base),
  ]);

  let primaryResults: LookupResult[] = [];
  if (jotobaRes.status === 'fulfilled' && jotobaRes.value.length > 0) {
    primaryResults = jotobaRes.value;
    statuses.push({ name: 'Jotoba', ok: true });
  } else {
    statuses.push({
      name: 'Jotoba',
      ok: false,
      error: jotobaRes.status === 'rejected' ? formatShortFetchError(jotobaRes.reason) : '未收录',
    });
    // Fallback to Jisho
    try {
      const jishoResults = await fetchJishoJa(query, base);
      primaryResults = jishoResults;
      if (jishoResults.length > 0) {
        statuses.push({ name: 'Jisho', ok: true });
      }
    } catch {
      // Jisho often blocks datacenter IPs (525/403); degrade silently when Youdao still covers the word
    }
  }

  let youdao: ParsedYoudaoJa | null = null;
  if (youdaoRes.status === 'fulfilled') {
    youdao = youdaoRes.value;
    statuses.push({ name: '有道日汉', ok: Boolean(youdao), error: youdao ? undefined : '未收录' });
  } else {
    statuses.push({ name: '有道日汉', ok: false, error: formatShortFetchError(youdaoRes.reason) });
  }

  // Smart deconjugation enrichment: if user searched an inflected form (e.g. 食べなかった)
  // and Jotoba resolved it to lemma 食べる while Youdao had no core dictionary hit (or only web_trans),
  // query Youdao for the lemma to attach the crisp dictionary Chinese meaning!
  const topLemma = primaryResults[0]?.term;
  if ((!youdao || !youdao.fromCoreDict) && topLemma && topLemma !== query.trim()) {
    try {
      const lemmaYoudao = await fetchYoudaoJa(topLemma, base);
      if (lemmaYoudao && (lemmaYoudao.fromCoreDict || !youdao)) {
        youdao = lemmaYoudao;
        const idx = statuses.findIndex((s) => s.name === '有道日汉');
        if (idx !== -1) statuses[idx] = { name: '有道日汉', ok: true };
      }
    } catch {
      // silent fallback
    }
  }

  // Merge Youdao Chinese meaning + examples into primary results
  if (primaryResults.length > 0) {
    const merged = primaryResults.map((item, idx) => {
      const jaMeta = { ...(item.meta as JaMeta) };
      const isMatchingYoudao =
        youdao &&
        (idx === 0 ||
          item.term === youdao.term ||
          (jaMeta.reading && jaMeta.reading === youdao.reading));

      const sources = [...item.sources];
      const audioUrls = [...item.audioUrls];
      let meaning = item.meaning;
      let examples = item.examples;
      let mergedPos = item.pos ?? [];

      if (isMatchingYoudao && youdao) {
        meaning = youdao.zhMeanings.slice(0, 3).join('；');
        if (!jaMeta.pitchAccent && youdao.pitch) jaMeta.pitchAccent = youdao.pitch;
        const youdaoPosTags = parseJapanesePosString(youdao.posList, item.term);
        mergedPos = mergePosLists(mergedPos, youdaoPosTags);
        if (mergedPos.length > 0) {
          jaMeta.pos = posTagsToLegacyMetaString(mergedPos) || jaMeta.pos;
        } else if (!jaMeta.pos && youdao.pos) {
          jaMeta.pos = youdao.pos;
        }
        if (youdao.audioUrl && !audioUrls.includes(youdao.audioUrl)) {
          audioUrls.push(youdao.audioUrl);
        }
        if (youdao.examples.length > 0) examples = youdao.examples;
        if (!sources.includes('有道日汉')) sources.push('有道日汉');
      }

      if (!meaning && item.secondaryMeanings && item.secondaryMeanings.length > 0) {
        meaning = item.secondaryMeanings[0];
      }

      return {
        ...item,
        meaning,
        audioUrls,
        examples,
        sources,
        pos: mergedPos.length > 0 ? mergedPos : undefined,
        meta: jaMeta,
      };
    });
    return { results: merged, statuses };
  }

  // If both Jotoba and Jisho failed/empty, still render Youdao JA-ZH cleanly!
  if (youdao) {
    const hasKanji = /[\u4E00-\u9FFF]/.test(youdao.term);
    const youdaoPosTags = parseJapanesePosString(youdao.posList, youdao.term);
    const meta: JaMeta = {
      kanji: hasKanji ? youdao.term : undefined,
      reading: youdao.reading || (!hasKanji ? youdao.term : ''),
      pitchAccent: youdao.pitch,
      pos: posTagsToLegacyMetaString(youdaoPosTags) || youdao.pos,
    };
    return {
      results: [
        {
          id: `ja-youdao-${youdao.term}`,
          lang: 'ja',
          term: youdao.term,
          meaning: youdao.zhMeanings.slice(0, 3).join('；'),
          audioUrls: youdao.audioUrl ? [youdao.audioUrl] : [],
          examples: youdao.examples,
          sources: ['有道日汉'],
          pos: youdaoPosTags.length > 0 ? youdaoPosTags : undefined,
          meta,
        },
      ],
      statuses,
    };
  }

  return { results: [], statuses };
}

// Occasional Simplified Chinese chars that leak into Youdao CJ Japanese entries (e.g. 習惯 -> 習慣)
const YOUDAO_CJ_SIMPLIFIED_FIX: Record<string, string> = {
  惯: '慣',
  习: '習',
  准: '準',
  备: '備',
  气: '気',
  约: '約',
  馆: '館',
  书: '書',
  体: '体',
  发: '発',
  变: '変',
  实: '実',
  关: '関',
  观: '観',
  觉: '覚',
  经: '経',
  济: '済',
  礼: '礼',
  战: '戦',
  声: '声',
  处: '処',
  乐: '楽',
  样: '様',
  检: '検',
  满: '満',
  点: '点',
  独: '独',
  总: '総',
  续: '続',
  转: '転',
  轻: '軽',
  迟: '遅',
  静: '静',
  广: '広',
  医: '医',
  当: '当',
  择: '択',
  来: '来',
  归: '帰',
  温: '温',
  绘: '絵',
  缘: '縁',
  脏: '臓',
  触: '触',
  险: '険',
  隐: '隠',
  颜: '顔',
  龄: '齢',
};

function fixYoudaoJaChars(str: string): string {
  return str.replace(/[\u4E00-\u9FFF]/g, (ch) => YOUDAO_CJ_SIMPLIFIED_FIX[ch] ?? ch);
}

function hasJapaneseKana(str: string): boolean {
  return /[\u3040-\u309F\u30A0-\u30FF]/.test(str);
}

function pickJaExamples(term: string, reading: string, pool: LookupExample[]): LookupExample[] {
  const stem =
    term.length >= 2 && /[るうくぐすつぬぶむい]$/.test(term) ? term.slice(0, -1) : term;
  const matched = pool.filter(
    (ex) =>
      ex.sentence.includes(term) ||
      (stem.length >= 2 && ex.sentence.includes(stem)) ||
      (reading.length >= 2 && ex.sentence.includes(reading)),
  );
  return (matched.length > 0 ? matched : pool).slice(0, 2);
}

async function fetchEnglishBridgeTopWord(query: string, base: string): Promise<string | null> {
  try {
    const url = `${base}/youdao/jsonapi?q=${encodeURIComponent(query)}`;
    const res = await fetchResilient(url, {}, 5000, 0);
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;
    const ce = data.ce as {
      word?: Array<{
        trs?: Array<{
          tr?: Array<{
            l?: { pos?: string; i?: Array<string | { '#text'?: string }> };
          }>;
        }>;
      }>;
    } | undefined;
    for (const group of ce?.word?.[0]?.trs ?? []) {
      for (const tr of group.tr ?? []) {
        const raw = (tr.l?.i ?? [])
          .map((p) => (typeof p === 'string' ? p : p?.['#text'] ?? ''))
          .join('')
          .trim();
        if (raw && /^[A-Za-z][A-Za-z\s-]{1,28}$/.test(raw)) {
          return raw;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

interface ZhToJaCandidate {
  term: string;
  reading?: string;
  pitch?: string;
  pos?: string;
  audioUrl?: string;
  nuance?: string;
  sourceName: string;
  preEnriched?: LookupResult;
}

/**
 * Reverse lookup: Chinese -> Japanese via Youdao CJ / NewCJ / WebTrans,
 * supplemented by Jotoba (direct enrichment + English-bridge fallback when CJ only has explanatory prose).
 */
export async function lookupZhToJapanese(
  query: string,
  options: LookupOptions = {},
): Promise<{ results: LookupResult[]; statuses: SourceStatus[] }> {
  const base = resolveDictApiBase(options.dictProxyBaseUrl);
  const statuses: SourceStatus[] = [];

  let data: Record<string, unknown>;
  try {
    const url = `${base}/youdao/jsonapi?le=jap&q=${encodeURIComponent(query)}`;
    const res = await fetchResilient(url, {}, 8500, 1);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()) as Record<string, unknown>;
  } catch (err) {
    statuses.push({ name: '有道汉日', ok: false, error: formatShortFetchError(err) });
    return { results: [], statuses };
  }

  const candidates: ZhToJaCandidate[] = [];
  const seen = new Set<string>();
  const examples: LookupExample[] = [];

  const pushCandidate = (c: ZhToJaCandidate) => {
    const cleanTerm = fixYoudaoJaChars(c.term).trim();
    if (!cleanTerm || seen.has(cleanTerm)) return;
    seen.add(cleanTerm);
    candidates.push({ ...c, term: cleanTerm });
  };

  // 1. If Youdao's JC matched an exact Japanese cognate (e.g. 准备 -> 準備 じゅんび ①), keep it as a strong candidate!
  const jc = data.jc as {
    word?: Array<{
      phonesup?: string;
      origin?: string;
      speech?: string;
      'return-phrase'?: { l?: { i?: string } };
      trs?: Array<{ pos?: string; tr?: Array<{ l?: { i?: string[] } }> }>;
    }>;
  } | undefined;
  const jcWord = jc?.word?.[0];
  if (jcWord?.origin && jcWord['return-phrase']?.l?.i) {
    const cleanOrigin = fixYoudaoJaChars(stripHtmlTags(jcWord.origin));
    const reading = stripHtmlTags(jcWord['return-phrase'].l.i);
    if (cleanOrigin && hasJapaneseKana(reading)) {
      pushCandidate({
        term: cleanOrigin,
        reading,
        pitch: jcWord.phonesup ? formatPitchBadge(jcWord.phonesup) : undefined,
        pos: jcWord.trs?.[0]?.pos,
        audioUrl: jcWord.speech ? `https://dict.youdao.com/dictvoice?audio=${jcWord.speech}` : undefined,
        sourceName: '有道汉日',
      });
    }
  }

  // 2. Youdao CJ (现代日汉汉日词典)
  const cj = data.cj as {
    word?: Array<{
      trs?: Array<{
        tr?: Array<{ l?: { i?: string[] } }>;
      }>;
    }>;
  } | undefined;

  for (const group of cj?.word?.[0]?.trs ?? []) {
    for (const tr of group.tr ?? []) {
      for (const line of tr.l?.i ?? []) {
        const cleaned = stripHtmlTags(String(line));
        const segments = cleaned.split(/[。；;]+/);
        for (const seg of segments) {
          let text = seg.trim();
          if (!text) continue;
          let nuance: string | undefined;
          const pMatch = text.match(/^[（(]([^）)]+)[）)]\s*(.+)$/);
          if (pMatch) {
            nuance = pMatch[1].trim();
            text = pMatch[2].trim();
          }
          text = text
            .replace(/^[…・〜～]+|[…・〜～]+$/g, '')
            .replace(/[（(][^）)]*[）)]/g, '')
            .trim();
          // Skip long explanatory clauses with commas (e.g. "状態、境遇、立場が苦しい") or prose negations ("正常でない")
          if (!text || /[、,]/.test(text) || text.length > 12) continue;
          if (/(?:でない|ではない|ていない|ではないか)$/.test(text)) continue;
          if (!hasJapaneseKana(text) && !/[\u4E00-\u9FFF]/.test(text)) continue;
          // Skip pure Chinese identical to query if it has no kana and wasn't confirmed by JC
          if (text === query.trim() && !hasJapaneseKana(text) && !jcWord?.origin) continue;
          pushCandidate({ term: text, nuance, sourceName: '有道汉日' });
        }
      }
    }
  }

  // 3. WebTrans exact matches (great for spoken phrases like 好久不见 -> お久しぶりです / 久しぶり)
  const webTrans = data.web_trans as {
    'web-translation'?: Array<{
      '@same'?: string;
      trans?: Array<{ value?: string }>;
    }>;
  } | undefined;
  const exactWt = webTrans?.['web-translation']?.find((w) => w['@same'] === 'true');
  for (const t of exactWt?.trans?.slice(0, 4) ?? []) {
    if (!t.value) continue;
    const val = stripHtmlTags(t.value).replace(/[。！!]+$/, '').trim();
    if (val && val.length <= 18 && hasJapaneseKana(val)) {
      pushCandidate({ term: val, sourceName: '有道汉日' });
    }
  }

  // 4. JLPT exam sentences from newcj + bilingual sentences (SWAPPED: sentence-translation is Japanese!)
  const newcj = data.newcj as {
    ja_exam_sents?: {
      sents?: Array<{
        level?: string;
        sent?: string;
        sentTrans?: string;
      }>;
    };
  } | undefined;
  for (const s of newcj?.ja_exam_sents?.sents?.slice(0, 4) ?? []) {
    if (s.sentTrans && hasJapaneseKana(s.sentTrans)) {
      examples.push({
        sentence: stripHtmlTags(s.sentTrans),
        translation: s.sent ? stripHtmlTags(s.sent) : undefined,
        source: s.level ? `JLPT ${s.level}` : '有道汉日',
      });
    }
  }

  const blng = data.blng_sents_part as {
    'sentence-pair'?: Array<{ sentence?: string; 'sentence-translation'?: string }>;
  } | undefined;
  for (const sp of blng?.['sentence-pair'] ?? []) {
    const jaSent = sp['sentence-translation'] ? stripHtmlTags(sp['sentence-translation']) : '';
    const zhSent = sp.sentence ? stripHtmlTags(sp.sentence) : undefined;
    if (jaSent && hasJapaneseKana(jaSent) && examples.length < 7) {
      if (!examples.some((e) => e.sentence === jaSent)) {
        examples.push({ sentence: jaSent, translation: zhSent, source: '双语例句' });
      }
    }
  }

  const hasYoudaoHits = candidates.length > 0;
  statuses.push({ name: '有道汉日', ok: hasYoudaoHits, error: hasYoudaoHits ? undefined : '无直接词条' });

  // 5. Smart English-bridge Jotoba supplement: when no direct Japanese Kanji cognate (JC) matched
  // and CJ yields <= 2 concise candidates (e.g. 尴尬 -> awkward -> 気まずい), bridge via English -> Jotoba!
  let jotobaBridgeUsed = false;
  if (!jcWord?.origin && candidates.length <= 2 && query.trim().length <= 4) {
    const enWord = await fetchEnglishBridgeTopWord(query.trim(), base);
    if (enWord) {
      try {
        const bridged = await fetchJotobaJa(enWord, base);
        const commonFirst = [...bridged].sort((a, b) => Number(Boolean(b.common)) - Number(Boolean(a.common)));
        for (const item of commonFirst.slice(0, 3)) {
          if (!seen.has(item.term)) {
            seen.add(item.term);
            candidates.unshift({
              term: item.term,
              sourceName: 'Jotoba',
              preEnriched: item,
            });
            jotobaBridgeUsed = true;
          }
        }
      } catch {
        // silent fallback
      }
    }
  }

  if (candidates.length === 0) {
    return { results: [], statuses };
  }

  const selected = candidates.slice(0, 4);

  // 6. Enrich non-bridged short Japanese candidates with Jotoba for kana reading, Tokyo pitch accent, POS & audio
  const enrichTargets = selected.slice(0, 3);
  const jotobaSettled = await Promise.allSettled(
    enrichTargets.map(async (cand) => {
      if (cand.preEnriched) return cand.preEnriched;
      if (cand.term.length > 10) return null;
      const list = await fetchJotobaJa(cand.term, base);
      return (
        list.find((r) => r.term === cand.term || (r.meta as JaMeta).reading === cand.term) ??
        list[0] ??
        null
      );
    }),
  );

  let jotobaOk = jotobaBridgeUsed;

  const results: LookupResult[] = selected.map((cand, idx) => {
    const settled = idx < jotobaSettled.length ? jotobaSettled[idx] : null;
    const jItem =
      cand.preEnriched ??
      (settled && settled.status === 'fulfilled' ? settled.value : null);
    if (jItem) jotobaOk = true;

    const jMeta = jItem ? (jItem.meta as JaMeta) : null;
    const finalTerm = jItem?.term || cand.term;
    const hasKanji = /[\u4E00-\u9FFF]/.test(finalTerm);
    const reading = jMeta?.reading || cand.reading || (!hasKanji ? finalTerm : '');
    const pitchAccent = jMeta?.pitchAccent || cand.pitch;
    const candPosTags = cand.pos ? parseJapanesePosString([cand.pos], finalTerm) : [];
    const mergedPos = mergePosLists(jItem?.pos, candPosTags);
    const pos = posTagsToLegacyMetaString(mergedPos) || jMeta?.pos || cand.pos;

    const audioUrls: string[] = [...(jItem?.audioUrls ?? [])];
    if (cand.audioUrl && !audioUrls.includes(cand.audioUrl)) audioUrls.push(cand.audioUrl);
    if (audioUrls.length === 0) {
      audioUrls.push(
        `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(reading || finalTerm)}&le=jap`,
      );
    }

    const sources = Array.from(new Set([cand.sourceName, ...(jItem ? ['Jotoba'] : [])]));
    const badges = ['中→日', ...(jItem?.common ? ['常用词'] : [])];

    const secondaryMeanings = [
      ...(cand.nuance ? [`语境：${cand.nuance}`] : []),
      ...(jItem?.secondaryMeanings?.slice(0, 2) ?? []),
    ];

    const meta: JaMeta = {
      kanji: hasKanji ? jMeta?.kanji || finalTerm : undefined,
      reading,
      pitchAccent,
      pos,
    };

    return {
      id: `zh2ja-${finalTerm}-${idx}`,
      lang: 'ja',
      term: finalTerm,
      meaning: query.trim(),
      secondaryMeanings: secondaryMeanings.length > 0 ? secondaryMeanings : undefined,
      audioUrls,
      examples: pickJaExamples(finalTerm, reading, examples),
      sources,
      common: jItem?.common,
      badges,
      pos: mergedPos.length > 0 ? mergedPos : undefined,
      meta,
    };
  });

  if (jotobaOk) {
    statuses.push({ name: 'Jotoba', ok: true });
  }

  return { results, statuses };
}
