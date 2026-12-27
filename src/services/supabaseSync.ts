import type { SupabaseClient } from '@supabase/supabase-js';
import {
  applyCloudSnapshotToLocal,
  createId,
  db,
  getMetaValue,
  setMetaValue,
  type SyncQueueRecord,
  type VocabMutationEvent,
} from '../db/database';
import { createEmptyMeta, type ContextEntry, type EnMeta, type JaMeta, type KoMeta, type Lang, type VocabItem, type WordStatus } from '../types/vocab';
import { normalizeTerm } from '../utils/langUtils';
import { createInitialFsrs } from './fsrsService';

export interface CloudWordRow {
  id: string;
  user_id: string;
  language: Lang;
  word: string;
  data: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface CloudSyncSummary {
  uploaded: number;
  downloaded: number;
  total: number;
}

const META_SESSION_OWNER = 'cloud_session_owner';
const META_LAST_CLOUD_USER = 'cloud_last_user_id';
const META_LAST_SYNC_AT = 'cloud_last_sync_at';

export function makeCloudDedupeKey(lang: Lang, termOrWord: string): string {
  return `${lang}::${normalizeTerm(termOrWord, lang)}`;
}

function makeQueueKey(userId: string, lang: Lang, termOrWord: string): string {
  return `${userId}::${makeCloudDedupeKey(lang, termOrWord)}`;
}

function isValidLang(v: unknown): v is Lang {
  return v === 'ja' || v === 'en' || v === 'ko';
}

function normalizeContexts(raw: unknown, fallbackTs: number): ContextEntry[] {
  if (!Array.isArray(raw)) return [];
  const list: ContextEntry[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string' && entry.trim()) {
      list.push({ id: createId('ctx'), sentence: entry.trim(), addedAt: fallbackTs });
      continue;
    }
    if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      const sentence = typeof obj.sentence === 'string' ? obj.sentence.trim() : '';
      if (!sentence) continue;
      list.push({
        id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : createId('ctx'),
        sentence,
        translation:
          typeof obj.translation === 'string' && obj.translation.trim()
            ? obj.translation.trim()
            : undefined,
        source:
          typeof obj.source === 'string' && obj.source.trim() ? obj.source.trim() : undefined,
        addedAt:
          typeof obj.addedAt === 'number' && Number.isFinite(obj.addedAt)
            ? obj.addedAt
            : fallbackTs,
      });
    }
  }
  return list;
}

function normalizeMeta(lang: Lang, rawMeta: unknown): JaMeta | EnMeta | KoMeta {
  const base = createEmptyMeta(lang);
  if (!rawMeta || typeof rawMeta !== 'object') return base;
  const m = rawMeta as Record<string, unknown>;
  if (lang === 'ja') {
    return {
      kanji: typeof m.kanji === 'string' && m.kanji.trim() ? m.kanji.trim() : undefined,
      reading: typeof m.reading === 'string' ? m.reading.trim() : '',
      pitchAccent:
        typeof m.pitchAccent === 'string' && m.pitchAccent.trim()
          ? m.pitchAccent.trim()
          : undefined,
      pos: typeof m.pos === 'string' && m.pos.trim() ? m.pos.trim() : undefined,
      pairedVerb:
        typeof m.pairedVerb === 'string' && m.pairedVerb.trim() ? m.pairedVerb.trim() : undefined,
    };
  }
  if (lang === 'en') {
    const validReg = ['casual', 'formal', 'slang', 'written', 'neutral'] as const;
    const reg =
      typeof m.register === 'string' && (validReg as readonly string[]).includes(m.register)
        ? (m.register as EnMeta['register'])
        : 'neutral';
    return {
      phonetic: typeof m.phonetic === 'string' && m.phonetic.trim() ? m.phonetic.trim() : undefined,
      collocations: Array.isArray(m.collocations)
        ? m.collocations.map((x) => String(x).trim()).filter(Boolean)
        : [],
      register: reg,
      nuance: typeof m.nuance === 'string' && m.nuance.trim() ? m.nuance.trim() : undefined,
    };
  }
  return {
    baseForm: typeof m.baseForm === 'string' && m.baseForm.trim() ? m.baseForm.trim() : undefined,
    actualPronunciation:
      typeof m.actualPronunciation === 'string' && m.actualPronunciation.trim()
        ? m.actualPronunciation.trim()
        : undefined,
    hanja: typeof m.hanja === 'string' && m.hanja.trim() ? m.hanja.trim() : undefined,
    pos: typeof m.pos === 'string' && m.pos.trim() ? m.pos.trim() : undefined,
  };
}

function normalizeFsrs(rawFsrs: unknown, fallbackNow: number): VocabItem['fsrs'] {
  if (rawFsrs && typeof rawFsrs === 'object') {
    const f = rawFsrs as Record<string, unknown>;
    if (
      typeof f.due === 'number' &&
      Number.isFinite(f.due) &&
      typeof f.stability === 'number' &&
      typeof f.difficulty === 'number' &&
      typeof f.reps === 'number' &&
      typeof f.state === 'number'
    ) {
      return {
        due: f.due,
        stability: f.stability,
        difficulty: f.difficulty,
        elapsed_days: typeof f.elapsed_days === 'number' ? f.elapsed_days : 0,
        scheduled_days: typeof f.scheduled_days === 'number' ? f.scheduled_days : 0,
        reps: f.reps,
        lapses: typeof f.lapses === 'number' ? f.lapses : 0,
        state: f.state,
        last_review:
          typeof f.last_review === 'number' && Number.isFinite(f.last_review)
            ? f.last_review
            : undefined,
      };
    }
  }
  return createInitialFsrs(fallbackNow);
}

/**
 * Hydrate a Supabase `words` row into a complete TriLex `VocabItem`.
 * Gracefully supports both full TriLex export JSON objects and minimal external rows
 * inserted by AI assistants (e.g. Muse): missing `status` defaults to `'active'` and
 * missing `fsrs` defaults to due-immediately so new words appear right in the Review queue.
 */
export function hydrateCloudRowToVocabItem(row: CloudWordRow): VocabItem | null {
  const data = row.data && typeof row.data === 'object' ? row.data : {};
  const lang: Lang | null = isValidLang(row.language)
    ? row.language
    : isValidLang(data.lang)
      ? data.lang
      : null;
  if (!lang) return null;

  const term =
    (typeof data.term === 'string' && data.term.trim()) ||
    (typeof row.word === 'string' && row.word.trim()) ||
    '';
  if (!term) return null;

  const rowCreatedMs = Date.parse(row.created_at);
  const rowUpdatedMs = Date.parse(row.updated_at);
  const createdAt =
    typeof data.createdAt === 'number' && Number.isFinite(data.createdAt)
      ? data.createdAt
      : Number.isFinite(rowCreatedMs)
        ? rowCreatedMs
        : Date.now();
  const dataUpdatedAt =
    typeof data.updatedAt === 'number' && Number.isFinite(data.updatedAt) ? data.updatedAt : 0;
  const updatedAt = Math.max(dataUpdatedAt, Number.isFinite(rowUpdatedMs) ? rowUpdatedMs : 0) || createdAt;

  const rawStatus = data.status;
  const status: WordStatus =
    rawStatus === 'inbox' || rawStatus === 'active' || rawStatus === 'archived'
      ? rawStatus
      : 'active';

  const id =
    typeof data.id === 'string' && data.id.trim()
      ? data.id.trim()
      : row.id || createId('w');

  const needsCompletion = data.needs_completion === true;

  return {
    id,
    lang,
    term,
    meaning: typeof data.meaning === 'string' ? data.meaning : '',
    status,
    encounterCount:
      typeof data.encounterCount === 'number' && data.encounterCount >= 1
        ? Math.floor(data.encounterCount)
        : 1,
    contexts: normalizeContexts(data.contexts, createdAt),
    linkedIds: Array.isArray(data.linkedIds)
      ? data.linkedIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [],
    tags: Array.isArray(data.tags)
      ? data.tags.map((x) => String(x).trim()).filter(Boolean)
      : [],
    meta: normalizeMeta(lang, data.meta),
    fsrs: normalizeFsrs(data.fsrs, createdAt),
    createdAt,
    updatedAt,
    ...(needsCompletion ? { needs_completion: true } : {}),
  };
}

/**
 * Convert a `VocabItem` into the Supabase `words` table payload.
 * `data` preserves the exact single-item export JSON structure for external AI interoperability.
 */
export function vocabItemToCloudRow(
  userId: string,
  item: VocabItem,
  wordOverride?: string,
): {
  user_id: string;
  language: Lang;
  word: string;
  data: VocabItem;
  created_at: string;
  updated_at: string;
} {
  let payloadData: VocabItem = item;
  if (!item.needs_completion && 'needs_completion' in item) {
    const cleaned = { ...item };
    delete cleaned.needs_completion;
    payloadData = cleaned;
  }

  return {
    user_id: userId,
    language: item.lang,
    word: (wordOverride ?? item.term).trim(),
    data: payloadData,
    created_at: new Date(item.createdAt || Date.now()).toISOString(),
    updated_at: new Date(item.updatedAt || Date.now()).toISOString(),
  };
}

/**
 * Queue local vocab mutations into IndexedDB `syncQueue` so offline edits/reviews survive
 * reloads and automatically flush when connectivity returns.
 */
export async function enqueueMutationForUser(
  userId: string,
  event: VocabMutationEvent,
): Promise<void> {
  const records: SyncQueueRecord[] = [];
  if (event.type === 'upsert') {
    for (const item of event.items) {
      records.push({
        key: makeQueueKey(userId, item.lang, item.term),
        userId,
        op: 'upsert',
        lang: item.lang,
        word: item.term.trim(),
        item,
        updatedAt: item.updatedAt,
      });
    }
  } else if (event.type === 'delete') {
    for (const entry of event.entries) {
      records.push({
        key: makeQueueKey(userId, entry.lang, entry.word),
        userId,
        op: 'delete',
        lang: entry.lang,
        word: entry.word.trim(),
        updatedAt: entry.updatedAt,
      });
    }
  } else if (event.type === 'replaceAll') {
    for (const entry of event.removed) {
      records.push({
        key: makeQueueKey(userId, entry.lang, entry.word),
        userId,
        op: 'delete',
        lang: entry.lang,
        word: entry.word.trim(),
        updatedAt: entry.updatedAt,
      });
    }
    for (const item of event.items) {
      records.push({
        key: makeQueueKey(userId, item.lang, item.term),
        userId,
        op: 'upsert',
        lang: item.lang,
        word: item.term.trim(),
        item,
        updatedAt: item.updatedAt,
      });
    }
  }

  if (records.length > 0) {
    await db.syncQueue.bulkPut(records);
  }
}

export async function countPendingMutations(userId: string): Promise<number> {
  return db.syncQueue.where('userId').equals(userId).count();
}

export async function getLastCloudSyncAt(): Promise<number | undefined> {
  return getMetaValue<number>(META_LAST_SYNC_AT);
}

/**
 * Flush all queued offline mutations for `userId` to Supabase.
 */
export async function flushPendingSyncQueue(
  client: SupabaseClient,
  userId: string,
): Promise<{ flushed: number; remaining: number }> {
  const pending = await db.syncQueue.where('userId').equals(userId).sortBy('updatedAt');
  if (pending.length === 0) return { flushed: 0, remaining: 0 };

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { flushed: 0, remaining: pending.length };
  }

  let flushed = 0;
  const deletes = pending.filter((r) => r.op === 'delete');
  const upserts = pending.filter((r) => r.op === 'upsert' && r.item);

  // 1. Process deletes
  for (const del of deletes) {
    const { error } = await client
      .from('words')
      .delete()
      .eq('user_id', userId)
      .eq('language', del.lang)
      .eq('word', del.word);
    if (error) {
      throw new Error(error.message || '删除云端词条失败');
    }
    await db.syncQueue.delete(del.key);
    flushed += 1;
  }

  // 2. Process upserts in batches of 50
  const BATCH_SIZE = 50;
  for (let i = 0; i < upserts.length; i += BATCH_SIZE) {
    const slice = upserts.slice(i, i + BATCH_SIZE);
    const rows = slice.map((r) => vocabItemToCloudRow(userId, r.item!, r.word));
    const { error } = await client
      .from('words')
      .upsert(rows, { onConflict: 'user_id,language,word' });
    if (error) {
      throw new Error(error.message || '写入云端词条失败');
    }
    await db.syncQueue.bulkDelete(slice.map((r) => r.key));
    flushed += slice.length;
  }

  const remaining = await countPendingMutations(userId);
  if (flushed > 0) {
    await setMetaValue(META_LAST_SYNC_AT, Date.now());
  }
  return { flushed, remaining };
}

async function fetchAllRemoteRows(
  client: SupabaseClient,
  userId: string,
): Promise<CloudWordRow[]> {
  const { data, error } = await client
    .from('words')
    .select('id, user_id, language, word, data, created_at, updated_at')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });

  if (error) {
    throw new Error(error.message || '拉取云端词库失败');
  }
  return (data ?? []) as CloudWordRow[];
}

/**
 * Compare two versions of the same word on initial login merge:
 * prioritize newer FSRS review progress first (last_review, then reps), then updatedAt.
 */
function pickInitialMergeWinner(local: VocabItem, remote: VocabItem): {
  winner: VocabItem;
  localWon: boolean;
} {
  const localLastRev = local.fsrs.last_review ?? 0;
  const remoteLastRev = remote.fsrs.last_review ?? 0;
  let localWon: boolean;

  if (localLastRev !== remoteLastRev) {
    localWon = localLastRev > remoteLastRev;
  } else if (local.fsrs.reps !== remote.fsrs.reps) {
    localWon = local.fsrs.reps > remote.fsrs.reps;
  } else {
    localWon = local.updatedAt >= remote.updatedAt;
  }

  const base = localWon ? local : remote;
  const mergedEncounter = Math.max(local.encounterCount, remote.encounterCount);
  const needsEncounterBump = mergedEncounter > base.encounterCount;

  const winner: VocabItem = needsEncounterBump
    ? {
        ...base,
        encounterCount: mergedEncounter,
        updatedAt: Math.max(local.updatedAt, remote.updatedAt),
      }
    : base;

  return { winner, localWon: localWon || needsEncounterBump };
}

/**
 * First-login migration & merge:
 * - If local data belongs to guest mode or this same user, merges local vocab into cloud
 *   deduplicating by (language, word) and preserving the newer FSRS review progress.
 * - If local data was a cache from a DIFFERENT cloud account, replaces local cache cleanly
 *   so accounts never leak into each other.
 */
export async function migrateAndMergeOnLogin(
  client: SupabaseClient,
  userId: string,
): Promise<CloudSyncSummary> {
  // Flush any already-queued offline mutations for THIS user first
  try {
    await flushPendingSyncQueue(client, userId);
  } catch {
    // Continue to pull/merge if queue flush hit transient issue
  }

  const previousOwner = await getMetaValue<string>(META_SESSION_OWNER);
  const lastCloudUser = await getMetaValue<string>(META_LAST_CLOUD_USER);
  const localItems = await db.vocab.toArray();
  const remoteRows = await fetchAllRemoteRows(client, userId);

  const remoteMap = new Map<string, { item: VocabItem; cloudWord: string }>();
  for (const row of remoteRows) {
    const hydrated = hydrateCloudRowToVocabItem(row);
    if (!hydrated) continue;
    remoteMap.set(makeCloudDedupeKey(hydrated.lang, hydrated.term), {
      item: hydrated,
      cloudWord: row.word,
    });
  }

  // Only merge local items if they originated in guest mode (never signed into another user)
  // OR belonged to this same user
  const localBelongsToDifferentUser =
    (previousOwner && previousOwner !== 'guest' && previousOwner !== userId) ||
    (previousOwner === 'guest' && lastCloudUser && lastCloudUser !== userId);

  const mergedMap = new Map<string, VocabItem>();
  const rowsToUpload: Array<{ item: VocabItem; wordOverride?: string }> = [];
  let downloaded = 0;

  // Seed merged map with all remote entries
  for (const [key, entry] of remoteMap.entries()) {
    mergedMap.set(key, entry.item);
  }

  if (!localBelongsToDifferentUser) {
    const localKeys = new Set<string>();
    for (const local of localItems) {
      const key = makeCloudDedupeKey(local.lang, local.term);
      localKeys.add(key);
      const remoteEntry = remoteMap.get(key);
      if (!remoteEntry) {
        mergedMap.set(key, local);
        rowsToUpload.push({ item: local });
      } else {
        const { winner, localWon } = pickInitialMergeWinner(local, remoteEntry.item);
        mergedMap.set(key, winner);
        if (localWon) {
          rowsToUpload.push({ item: winner, wordOverride: remoteEntry.cloudWord });
        }
      }
    }
    for (const key of remoteMap.keys()) {
      if (!localKeys.has(key)) downloaded += 1;
    }
  } else {
    downloaded = remoteMap.size;
  }

  // Upload local-only and local-winning items in batches of 50
  const BATCH_SIZE = 50;
  for (let i = 0; i < rowsToUpload.length; i += BATCH_SIZE) {
    const slice = rowsToUpload.slice(i, i + BATCH_SIZE);
    const payload = slice.map((r) => vocabItemToCloudRow(userId, r.item, r.wordOverride));
    const { error } = await client
      .from('words')
      .upsert(payload, { onConflict: 'user_id,language,word' });
    if (error) {
      throw new Error(error.message || '上传本地词库失败');
    }
  }

  const finalItems = Array.from(mergedMap.values());
  await applyCloudSnapshotToLocal(finalItems);
  await setMetaValue(META_SESSION_OWNER, userId);
  await setMetaValue(META_LAST_CLOUD_USER, userId);
  await setMetaValue(META_LAST_SYNC_AT, Date.now());

  return {
    uploaded: rowsToUpload.length,
    downloaded,
    total: finalItems.length,
  };
}

/**
 * Ongoing sync (used on Review/Library tab entry, reconnect, manual refresh, and before backup export):
 * 1. Flushes any pending offline mutations first.
 * 2. Pulls latest rows from Supabase `words`.
 * 3. Reconciles by `updatedAt` (last-write-wins) while honoring any still-pending offline queue ops
 *    and immediately surfacing words inserted externally (e.g. by Muse or another device).
 */
export async function pullLatestFromCloud(
  client: SupabaseClient,
  userId: string,
): Promise<{ total: number; changed: boolean; pushed: number }> {
  let pushed = 0;
  try {
    const res = await flushPendingSyncQueue(client, userId);
    pushed = res.flushed;
  } catch {
    // If offline or transient error, keep queue intact and attempt pull (which will also throw cleanly)
  }

  const remoteRows = await fetchAllRemoteRows(client, userId);
  const pendingList = await db.syncQueue.where('userId').equals(userId).toArray();
  const pendingMap = new Map<string, SyncQueueRecord>();
  for (const p of pendingList) {
    pendingMap.set(makeCloudDedupeKey(p.lang, p.word), p);
  }

  const localItems = await db.vocab.toArray();
  const localByKey = new Map<string, VocabItem>();
  for (const item of localItems) {
    localByKey.set(makeCloudDedupeKey(item.lang, item.term), item);
  }

  const mergedMap = new Map<string, VocabItem>();
  const staleQueueKeysToClear: string[] = [];

  for (const row of remoteRows) {
    const remoteItem = hydrateCloudRowToVocabItem(row);
    if (!remoteItem) continue;
    const key = makeCloudDedupeKey(remoteItem.lang, remoteItem.term);
    const pending = pendingMap.get(key);

    if (pending) {
      // Last-write-wins between pending local op and remote row
      if (remoteItem.updatedAt > pending.updatedAt) {
        mergedMap.set(key, remoteItem);
        staleQueueKeysToClear.push(pending.key);
      } else if (pending.op === 'upsert' && pending.item) {
        mergedMap.set(key, pending.item);
      }
      // If pending.op === 'delete' and pending.updatedAt >= remoteItem.updatedAt, omit from mergedMap
    } else {
      mergedMap.set(key, remoteItem);
    }
  }

  // Keep any locally queued offline additions that haven't reached cloud yet
  for (const [key, pending] of pendingMap.entries()) {
    if (!mergedMap.has(key) && pending.op === 'upsert' && pending.item) {
      mergedMap.set(key, pending.item);
    }
  }

  if (staleQueueKeysToClear.length > 0) {
    await db.syncQueue.bulkDelete(staleQueueKeysToClear);
  }

  const nextItems = Array.from(mergedMap.values());

  // Detect whether local Dexie snapshot actually changed to avoid unnecessary re-renders
  let changed = nextItems.length !== localItems.length;
  if (!changed) {
    for (const item of nextItems) {
      const prev = localByKey.get(makeCloudDedupeKey(item.lang, item.term));
      if (
        !prev ||
        prev.updatedAt !== item.updatedAt ||
        prev.status !== item.status ||
        prev.meaning !== item.meaning ||
        prev.fsrs.reps !== item.fsrs.reps ||
        prev.fsrs.due !== item.fsrs.due ||
        prev.encounterCount !== item.encounterCount ||
        prev.contexts.length !== item.contexts.length ||
        Boolean(prev.needs_completion) !== Boolean(item.needs_completion)
      ) {
        changed = true;
        break;
      }
    }
  }

  if (changed) {
    await applyCloudSnapshotToLocal(nextItems);
  }

  await setMetaValue(META_SESSION_OWNER, userId);
  await setMetaValue(META_LAST_CLOUD_USER, userId);
  await setMetaValue(META_LAST_SYNC_AT, Date.now());

  return { total: nextItems.length, changed, pushed };
}

export async function prepareSignOut(
  client: SupabaseClient,
  userId: string,
): Promise<void> {
  try {
    await flushPendingSyncQueue(client, userId);
  } catch {
    // Allow signing out even if offline
  }
  await setMetaValue(META_LAST_CLOUD_USER, userId);
  await setMetaValue(META_SESSION_OWNER, 'guest');
}
