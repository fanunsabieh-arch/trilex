import type { JaMeta } from '../../types/vocab';
import { formatPitchBadge, splitJapaneseMorae } from '../../utils/langUtils';
import { fetchWithTimeout, resolveDictApiBase, stripHtmlTags } from './http';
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
  audioUrl?: string;
  examples: LookupExample[];
}

async function fetchYoudaoJa(query: string, base: string): Promise<ParsedYoudaoJa | null> {
  const url = `${base}/youdao/jsonapi?le=jap&q=${encodeURIComponent(query)}`;
  const res = await fetchWithTimeout(url, {}, 4000);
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

  const extractTrs = (
    trs?: Array<{ pos?: string; tr?: Array<{ l?: { i?: string[] } }> }>,
  ) => {
    for (const group of trs ?? []) {
      if (!pos && group.pos) pos = group.pos;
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
    audioUrl,
    examples,
  };
}

async function fetchJotobaJa(query: string, base: string): Promise<LookupResult[]> {
  const url = `${base}/jotoba/api/search/words`;
  const res = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, language: 'English', no_english: false }),
    },
    4000,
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
    const pos = mapJotobaPos(firstSense?.pos);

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
      meta,
    };
  });
}

async function fetchJishoJa(query: string, base: string): Promise<LookupResult[]> {
  const url = `${base}/jisho/api/v1/search/words?keyword=${encodeURIComponent(query)}`;
  const res = await fetchWithTimeout(url, {}, 4000);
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
    const posRaw = entry.senses?.[0]?.parts_of_speech?.slice(0, 2).join(' / ');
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
      error: jotobaRes.status === 'rejected' ? String(jotobaRes.reason) : '无匹配',
    });
    // Fallback to Jisho
    try {
      const jishoResults = await fetchJishoJa(query, base);
      primaryResults = jishoResults;
      statuses.push({ name: 'Jisho', ok: jishoResults.length > 0 });
    } catch (err) {
      statuses.push({ name: 'Jisho', ok: false, error: String(err) });
    }
  }

  let youdao: ParsedYoudaoJa | null = null;
  if (youdaoRes.status === 'fulfilled') {
    youdao = youdaoRes.value;
    statuses.push({ name: '有道日汉', ok: Boolean(youdao) });
  } else {
    statuses.push({ name: '有道日汉', ok: false, error: String(youdaoRes.reason) });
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

      if (isMatchingYoudao && youdao) {
        meaning = youdao.zhMeanings.slice(0, 3).join('；');
        if (!jaMeta.pitchAccent && youdao.pitch) jaMeta.pitchAccent = youdao.pitch;
        if (!jaMeta.pos && youdao.pos) jaMeta.pos = youdao.pos;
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
        meta: jaMeta,
      };
    });
    return { results: merged, statuses };
  }

  // If both Jotoba and Jisho failed/empty, still render Youdao JA-ZH cleanly!
  if (youdao) {
    const hasKanji = /[\u4E00-\u9FFF]/.test(youdao.term);
    const meta: JaMeta = {
      kanji: hasKanji ? youdao.term : undefined,
      reading: youdao.reading || (!hasKanji ? youdao.term : ''),
      pitchAccent: youdao.pitch,
      pos: youdao.pos,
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
          meta,
        },
      ],
      statuses,
    };
  }

  return { results: [], statuses };
}
