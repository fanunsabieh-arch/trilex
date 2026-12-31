import type { SupabaseClient } from '@supabase/supabase-js';
import { createId, db, getMetaValue, setMetaValue, updateVocabItem } from '../db/database';
import type {
  AppSettings,
  ContextEntry,
  EnMeta,
  JaMeta,
  KoMeta,
  PosTag,
  VocabItem,
} from '../types/vocab';
import { normalizeTerm } from '../utils/langUtils';
import {
  inferPosForVocabItem,
  isOnlyFallbackOtherPos,
  mergePosLists,
  normalizePosList,
} from '../utils/posUtils';
import {
  enrichVocabItemWithAi,
  lookupOnlineDictionary,
  needsAiEnrichment,
  type LookupResult,
} from './dictionary';

export interface ApiTokenRecord {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  is_revoked: boolean;
}

export interface CreatedApiToken {
  id: string;
  label: string;
  token: string;
  created_at: string;
}

export function isMuseRpcMissingError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('could not find the function') ||
    (lower.includes('function') && lower.includes('does not exist')) ||
    lower.includes('404')
  );
}

/**
 * List current user's API tokens via authenticated-only SECURITY DEFINER RPC.
 * Never returns plaintext tokens or hashes.
 */
export async function listApiTokens(client: SupabaseClient): Promise<ApiTokenRecord[]> {
  const { data, error } = await client.rpc('list_api_tokens');
  if (error) {
    throw new Error(error.message || '获取 API 令牌列表失败');
  }
  if (!Array.isArray(data)) return [];
  return data.map((row) => {
    const r = row as Record<string, unknown>;
    return {
      id: String(r.id ?? ''),
      label: String(r.label ?? 'Muse'),
      created_at: String(r.created_at ?? ''),
      last_used_at: r.last_used_at ? String(r.last_used_at) : null,
      revoked_at: r.revoked_at ? String(r.revoked_at) : null,
      is_revoked: Boolean(r.is_revoked ?? r.revoked_at),
    };
  });
}

/**
 * Create a new personal API token (32-byte random base64url).
 * Plaintext is returned ONCE by Postgres and must NEVER be persisted to localStorage or logged.
 */
export async function createApiToken(
  client: SupabaseClient,
  label: string = 'Muse',
): Promise<CreatedApiToken> {
  const cleanLabel = label.trim() || 'Muse';
  const { data, error } = await client.rpc('create_api_token', { label: cleanLabel });
  if (error) {
    throw new Error(error.message || '生成 API 令牌失败');
  }
  const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const token = typeof obj.token === 'string' ? obj.token : '';
  if (!token) {
    throw new Error('服务端未返回有效令牌');
  }
  return {
    id: String(obj.id ?? ''),
    label: String(obj.label ?? cleanLabel),
    token,
    created_at: String(obj.created_at ?? new Date().toISOString()),
  };
}

/**
 * Revoke one of the current user's API tokens.
 */
export async function revokeApiToken(
  client: SupabaseClient,
  tokenId: string,
): Promise<boolean> {
  const { data, error } = await client.rpc('revoke_api_token', { id: tokenId });
  if (error) {
    throw new Error(error.message || '吊销令牌失败');
  }
  if (data && typeof data === 'object' && 'revoked' in (data as Record<string, unknown>)) {
    return Boolean((data as Record<string, unknown>).revoked);
  }
  return true;
}

// ================= Background Auto-Completion for `needs_completion` Words =================

const completionInFlight = new Set<string>();
const completionAttemptedThisSession = new Set<string>();

function mergeMetaNonDestructive(
  lang: VocabItem['lang'],
  cur: VocabItem['meta'],
  gen: VocabItem['meta'],
): { merged: VocabItem['meta']; enrichedField: boolean } {
  if (lang === 'ja') {
    const a = cur as JaMeta;
    const b = gen as JaMeta;
    const next: JaMeta = {
      kanji: a.kanji?.trim() || b.kanji?.trim() || undefined,
      reading: a.reading?.trim() || b.reading?.trim() || '',
      pitchAccent: a.pitchAccent?.trim() || b.pitchAccent?.trim() || undefined,
      pos: a.pos?.trim() || b.pos?.trim() || undefined,
      pairedVerb: a.pairedVerb?.trim() || b.pairedVerb?.trim() || undefined,
    };
    const enrichedField =
      Boolean(!a.kanji?.trim() && next.kanji) ||
      Boolean(!a.reading?.trim() && next.reading) ||
      Boolean(!a.pitchAccent?.trim() && next.pitchAccent) ||
      Boolean(!a.pos?.trim() && next.pos) ||
      Boolean(!a.pairedVerb?.trim() && next.pairedVerb);
    return { merged: next, enrichedField };
  }

  if (lang === 'en') {
    const a = cur as EnMeta;
    const b = gen as EnMeta;
    const nextCollocations =
      a.collocations.length > 0 ? a.collocations : (b.collocations ?? []).slice(0, 6);
    const next: EnMeta = {
      phonetic: a.phonetic?.trim() || b.phonetic?.trim() || undefined,
      collocations: nextCollocations,
      register:
        a.register && a.register !== 'neutral' ? a.register : (b.register ?? 'neutral'),
      nuance: a.nuance?.trim() || b.nuance?.trim() || undefined,
    };
    const enrichedField =
      Boolean(!a.phonetic?.trim() && next.phonetic) ||
      (a.collocations.length === 0 && next.collocations.length > 0) ||
      Boolean(!a.nuance?.trim() && next.nuance) ||
      Boolean((!a.register || a.register === 'neutral') && next.register !== 'neutral');
    return { merged: next, enrichedField };
  }

  const a = cur as KoMeta;
  const b = gen as KoMeta;
  const next: KoMeta = {
    baseForm: a.baseForm?.trim() || b.baseForm?.trim() || undefined,
    actualPronunciation:
      a.actualPronunciation?.trim() || b.actualPronunciation?.trim() || undefined,
    hanja: a.hanja?.trim() || b.hanja?.trim() || undefined,
    pos: a.pos?.trim() || b.pos?.trim() || undefined,
  };
  const enrichedField =
    Boolean(!a.baseForm?.trim() && next.baseForm) ||
    Boolean(!a.actualPronunciation?.trim() && next.actualPronunciation) ||
    Boolean(!a.hanja?.trim() && next.hanja) ||
    Boolean(!a.pos?.trim() && next.pos);
  return { merged: next, enrichedField };
}

function pickBestLookupMatch(item: VocabItem, results: LookupResult[]): LookupResult | null {
  if (results.length === 0) return null;
  const targetNorm = normalizeTerm(item.term, item.lang);
  const exact = results.find((r) => normalizeTerm(r.term, item.lang) === targetNorm);
  return exact ?? results[0];
}

async function enrichSinglePendingWord(
  item: VocabItem,
  settings: AppSettings,
): Promise<boolean> {
  if (completionInFlight.has(item.id) || completionAttemptedThisSession.has(item.id)) {
    return false;
  }
  completionInFlight.add(item.id);
  completionAttemptedThisSession.add(item.id);

  try {
    let workingMeaning = item.meaning.trim();
    let workingMeta: VocabItem['meta'] = item.meta;
    let workingPos: PosTag[] = normalizePosList(item.pos);
    let addedContext: ContextEntry | null = null;
    let gotAnyEnrichment = false;

    // 1. Free online dictionary lookup (non-blocking, timeout-guarded inside adapter)
    try {
      const dictRes = await lookupOnlineDictionary(item.term, item.lang, {
        krdictApiKey: settings.krdictApiKey,
        dictProxyBaseUrl: settings.dictProxyBaseUrl,
        direction: 'foreign-to-zh',
      });
      const best = pickBestLookupMatch(item, dictRes.results);
      if (best) {
        if (!workingMeaning && best.meaning.trim()) {
          workingMeaning = best.meaning.trim();
          gotAnyEnrichment = true;
        }
        const metaMerge = mergeMetaNonDestructive(item.lang, workingMeta, best.meta);
        workingMeta = metaMerge.merged;
        if (metaMerge.enrichedField) gotAnyEnrichment = true;

        if (best.pos && best.pos.length > 0 && isOnlyFallbackOtherPos(workingPos)) {
          workingPos = mergePosLists(best.pos);
          gotAnyEnrichment = true;
        }

        if (item.contexts.length === 0 && best.examples.length > 0) {
          const ex = best.examples[0];
          if (ex.sentence.trim()) {
            addedContext = {
              id: createId('ctx'),
              sentence: ex.sentence.trim(),
              translation: ex.translation?.trim() || undefined,
              source: ex.source?.trim() || '词典补全',
              addedAt: Date.now(),
            };
            gotAnyEnrichment = true;
          }
        }
      }
    } catch {
      // Dictionary lookup failed; continue cleanly to optional AI or keep needs_completion=true
    }

    // 2. Optional BYOK AI enrichment if configured and fields are still sparse
    const candidate: VocabItem = {
      ...item,
      meaning: workingMeaning,
      meta: workingMeta,
      pos: workingPos.length > 0 ? workingPos : item.pos,
      contexts: addedContext ? [addedContext, ...item.contexts] : item.contexts,
    };

    if (settings.aiApiKey?.trim() && needsAiEnrichment(candidate)) {
      try {
        const aiPatch = await enrichVocabItemWithAi(candidate, settings);
        if (!workingMeaning && aiPatch.meaning.trim()) {
          workingMeaning = aiPatch.meaning.trim();
          gotAnyEnrichment = true;
        }
        const metaMerge = mergeMetaNonDestructive(item.lang, workingMeta, aiPatch.meta);
        workingMeta = metaMerge.merged;
        if (metaMerge.enrichedField) gotAnyEnrichment = true;

        if (aiPatch.pos && aiPatch.pos.length > 0 && isOnlyFallbackOtherPos(workingPos)) {
          workingPos = mergePosLists(aiPatch.pos);
          gotAnyEnrichment = true;
        }

        if (!addedContext && item.contexts.length === 0 && aiPatch.newContext) {
          addedContext = {
            id: createId('ctx'),
            sentence: aiPatch.newContext.sentence,
            translation: aiPatch.newContext.translation,
            source: aiPatch.newContext.source,
            addedAt: Date.now(),
          };
          gotAnyEnrichment = true;
        }
      } catch {
        // AI failure never discards dictionary data or deletes the word
      }
    }

    if (!gotAnyEnrichment) {
      // Preserve word & keep needs_completion=true so next app open retries
      return false;
    }

    // Re-read latest item from Dexie right before saving so we never clobber user reviews/edits
    const latest = await db.vocab.get(item.id);
    if (!latest || !latest.needs_completion) return false;

    const finalMetaMerge = mergeMetaNonDestructive(latest.lang, latest.meta, workingMeta);
    const finalContexts =
      latest.contexts.length === 0 && addedContext
        ? [addedContext]
        : latest.contexts;
    const finalMeaning = latest.meaning.trim() || workingMeaning;
    const latestPos = normalizePosList(latest.pos);
    const finalPos =
      latestPos.length > 0 && !isOnlyFallbackOtherPos(latestPos)
        ? latestPos
        : workingPos.length > 0
          ? workingPos
          : inferPosForVocabItem({
              lang: latest.lang,
              term: latest.term,
              meaning: finalMeaning,
              meta: finalMetaMerge.merged,
              tags: latest.tags,
            });

    await updateVocabItem(latest.id, {
      meaning: finalMeaning,
      meta: finalMetaMerge.merged,
      pos: finalPos,
      contexts: finalContexts,
      needs_completion: undefined,
    });
    return true;
  } catch {
    return false;
  } finally {
    completionInFlight.delete(item.id);
  }
}

/**
 * Scan local Dexie cache (after cloud pull) for `needs_completion=true` words
 * and enrich them asynchronously in the background without blocking sync or UI.
 * Successfully enriched words have `needs_completion` cleared and are synced back to Supabase.
 */
export async function completePendingMuseWords(
  settings: AppSettings,
): Promise<{ completed: number; pendingRemaining: number }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { completed: 0, pendingRemaining: 0 };
  }

  const all = await db.vocab.toArray();
  const candidates = all.filter(
    (item) =>
      item.needs_completion === true &&
      !completionInFlight.has(item.id) &&
      !completionAttemptedThisSession.has(item.id),
  );

  if (candidates.length === 0) {
    return { completed: 0, pendingRemaining: 0 };
  }

  // Cap per-sweep batch gently so massive imports don't flood external dictionaries at once
  const batch = candidates.slice(0, 15);
  let completed = 0;

  // Run sequentially to stay polite to dictionary APIs and keep UI silky smooth
  for (const item of batch) {
    const ok = await enrichSinglePendingWord(item, settings);
    if (ok) completed += 1;
  }

  const remainingAll = await db.vocab.toArray();
  const pendingRemaining = remainingAll.filter((i) => i.needs_completion === true).length;
  return { completed, pendingRemaining };
}

const POS_DICT_CHECKED_META_KEY = 'pos_dict_backfill_checked_v1';
const posDictBackfillInFlight = new Set<string>();

/**
 * Mark a vocab item as having user-confirmed POS so background dictionary backfill never overwrites it.
 */
export async function markPosManuallySet(vocabId: string): Promise<void> {
  const checkedList = (await getMetaValue<string[]>(POS_DICT_CHECKED_META_KEY)) ?? [];
  if (!checkedList.includes(vocabId)) {
    checkedList.push(vocabId);
    await setMetaValue(POS_DICT_CHECKED_META_KEY, checkedList);
  }
}

/**
 * Gently enrich ONLY the `pos` field (never touching FSRS, contexts, status, or meaning)
 * for existing vocabulary entries whose local deterministic backfill fell back to bare "其他".
 * Each word is looked up against free online dictionaries at most once.
 */
export async function backfillFallbackPosWithDictionary(
  settings: AppSettings,
): Promise<{ enriched: number }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { enriched: 0 };
  }

  const checkedList = (await getMetaValue<string[]>(POS_DICT_CHECKED_META_KEY)) ?? [];
  const checkedSet = new Set(checkedList);

  const all = await db.vocab.toArray();
  const candidates = all.filter(
    (item) =>
      !item.needs_completion &&
      isOnlyFallbackOtherPos(item.pos) &&
      !checkedSet.has(item.id) &&
      !posDictBackfillInFlight.has(item.id),
  );

  if (candidates.length === 0) return { enriched: 0 };

  const batch = candidates.slice(0, 12);
  let enriched = 0;

  for (const item of batch) {
    posDictBackfillInFlight.add(item.id);
    try {
      const dictRes = await lookupOnlineDictionary(item.term, item.lang, {
        krdictApiKey: settings.krdictApiKey,
        dictProxyBaseUrl: settings.dictProxyBaseUrl,
        direction: 'foreign-to-zh',
      });
      const best = pickBestLookupMatch(item, dictRes.results);
      checkedSet.add(item.id);

      if (best?.pos && best.pos.length > 0 && !isOnlyFallbackOtherPos(best.pos)) {
        // Re-read latest item right before patching ONLY `pos` so FSRS & user edits are never touched
        const latest = await db.vocab.get(item.id);
        if (latest && isOnlyFallbackOtherPos(latest.pos)) {
          await updateVocabItem(latest.id, { pos: mergePosLists(best.pos) });
          enriched += 1;
        }
      }
    } catch {
      // Transient network error: don't mark checked so a future online open can retry cleanly
    } finally {
      posDictBackfillInFlight.delete(item.id);
    }
  }

  await setMetaValue(POS_DICT_CHECKED_META_KEY, Array.from(checkedSet));
  return { enriched };
}
