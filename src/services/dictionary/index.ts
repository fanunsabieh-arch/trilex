import { getCachedDictLookup, setCachedDictLookup } from '../../db/database';
import type { Lang } from '../../types/vocab';
import { normalizeTerm } from '../../utils/langUtils';
import { lookupEnglish } from './enAdapter';
import { lookupJapanese } from './jaAdapter';
import { lookupKorean } from './koAdapter';
import type { LookupOptions, LookupResponse } from './types';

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
  if (!cleanQuery) {
    return {
      query: '',
      lang,
      results: [],
      sourceStatuses: [],
      fromCache: false,
      fetchedAt: Date.now(),
    };
  }

  const keySuffix = lang === 'ko' && options.krdictApiKey?.trim() ? ':krdict2' : '';
  const cacheKey = `${lang}:${normalizeTerm(cleanQuery, lang)}${keySuffix}`;

  if (!options.bypassCache) {
    const mem = memoryCache.get(cacheKey);
    if (mem && Date.now() - mem.fetchedAt < CACHE_TTL_MS) {
      return { ...mem, fromCache: true };
    }
    const dbCached = await getCachedDictLookup<LookupResponse>(cacheKey, CACHE_TTL_MS);
    if (dbCached && dbCached.results.length > 0) {
      memoryCache.set(cacheKey, dbCached);
      return { ...dbCached, fromCache: true };
    }
  }

  const { results, statuses } =
    lang === 'en'
      ? await lookupEnglish(cleanQuery, options)
      : lang === 'ja'
        ? await lookupJapanese(cleanQuery, options)
        : await lookupKorean(cleanQuery, options);

  const response: LookupResponse = {
    query: cleanQuery,
    lang,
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
