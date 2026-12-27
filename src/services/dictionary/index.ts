import { getCachedDictLookup, setCachedDictLookup } from '../../db/database';
import type { Lang } from '../../types/vocab';
import { detectInputScript, looksClearlyChinese, normalizeTerm } from '../../utils/langUtils';
import { lookupEnglish, lookupZhToEnglish } from './enAdapter';
import { lookupJapanese, lookupZhToJapanese } from './jaAdapter';
import { lookupKorean, lookupZhToKorean } from './koAdapter';
import type { LookupDirection, LookupOptions, LookupResponse } from './types';

export * from './aiAdapter';
export * from './http';
export * from './types';

const memoryCache = new Map<string, LookupResponse>();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export async function lookupOnlineDictionary(
  query: string,
  lang: Lang,
  options: LookupOptions = {},
): Promise<LookupResponse> {
  const cleanQuery = query.trim();
  const requestedDir = options.direction ?? 'auto';
  if (!cleanQuery) {
    return {
      query: '',
      lang,
      direction: 'foreign-to-zh',
      results: [],
      sourceStatuses: [],
      fromCache: false,
      fetchedAt: Date.now(),
    };
  }

  const keySuffix = lang === 'ko' && options.krdictApiKey?.trim() ? ':krdict2' : '';
  const cacheKey = `v3:${lang}:${requestedDir}:${normalizeTerm(cleanQuery, lang)}${keySuffix}`;

  if (!options.bypassCache) {
    const mem = memoryCache.get(cacheKey);
    if (mem && Date.now() - mem.fetchedAt < CACHE_TTL_MS) {
      return { ...mem, fromCache: true };
    }
    const dbCached = await getCachedDictLookup<LookupResponse>(cacheKey, CACHE_TTL_MS);
    if (dbCached && dbCached.results.length > 0 && dbCached.direction) {
      memoryCache.set(cacheKey, dbCached);
      return { ...dbCached, fromCache: true };
    }
  }

  const script = detectInputScript(cleanQuery);
  let resolvedDirection: LookupDirection = 'foreign-to-zh';
  let results: LookupResponse['results'] = [];
  let statuses: LookupResponse['sourceStatuses'] = [];

  const runReverse = async () => {
    resolvedDirection = 'zh-to-foreign';
    const res =
      lang === 'en'
        ? await lookupZhToEnglish(cleanQuery, options)
        : lang === 'ja'
          ? await lookupZhToJapanese(cleanQuery, options)
          : await lookupZhToKorean(cleanQuery, options);
    results = res.results;
    statuses = res.statuses;
  };

  const runForward = async () => {
    resolvedDirection = 'foreign-to-zh';
    const res =
      lang === 'en'
        ? await lookupEnglish(cleanQuery, options)
        : lang === 'ja'
          ? await lookupJapanese(cleanQuery, options)
          : await lookupKorean(cleanQuery, options);
    results = res.results;
    statuses = res.statuses;
  };

  if (requestedDir === 'zh-to-foreign') {
    await runReverse();
  } else if (requestedDir === 'foreign-to-zh') {
    await runForward();
  } else if (script === 'hanzi') {
    if (lang === 'en' || lang === 'ko') {
      await runReverse();
    } else if (looksClearlyChinese(cleanQuery)) {
      await runReverse();
    } else {
      // Shared Hanzi/Kanji in Japanese mode: try JA->ZH first; if no Japanese headword matches, seamlessly fall back to ZH->JA!
      await runForward();
      if (results.length === 0) {
        await runReverse();
      }
    }
  } else {
    await runForward();
  }

  const response: LookupResponse = {
    query: cleanQuery,
    lang,
    direction: resolvedDirection,
    results,
    sourceStatuses: statuses,
    fromCache: false,
    fetchedAt: Date.now(),
  };

  if (results.length > 0) {
    memoryCache.set(cacheKey, response);
    void setCachedDictLookup(cacheKey, response);
  }

  return response;
}
