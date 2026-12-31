import type { SupabaseClient } from '@supabase/supabase-js';
import {
  applyCloudExcerptsSnapshotToLocal,
  applyCloudSnapshotToLocal,
  createId,
  db,
  getMetaValue,
  makeExcerptWordKey,
  patchLocalVocabCloudIds,
  setMetaValue,
  type ExcerptMutationEvent,
  type ExcerptSyncQueueRecord,
  type SyncQueueRecord,
  type VocabMutationEvent,
} from '../db/database';
import {
  createEmptyMeta,
  type ContextEntry,
  type EnMeta,
  type ExcerptItem,
  type ExcerptWordLink,
  type GrammarNote,
  type JaMeta,
  type KoMeta,
  type Lang,
  type VocabItem,
  type WordStatus,
} from '../types/vocab';
import { normalizeTerm } from '../utils/langUtils';
import { arePosListsEqual, normalizePosList } from '../utils/posUtils';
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

export interface CloudExcerptRow {
  id: string;
  user_id: string;
  language: Lang;
  title: string | null;
  original_text: string;
  translation: string | null;
  source: string | null;
  note: string | null;
  tags: string[] | null;
  grammar_notes: unknown;
  pinned?: boolean | null;
  created_at: string;
  updated_at: string;
}

export interface CloudExcerptWordRow {
  excerpt_id: string;
  word_id: string;
  created_at?: string;
}

export interface CloudSyncSummary {
  uploaded: number;
  downloaded: number;
  total: number;
  uploadedExcerpts?: number;
  downloadedExcerpts?: number;
  totalExcerpts?: number;
  excerptsTableMissing?: boolean;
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

function makeExcerptQueueKey(userId: string, excerptId: string): string {
  return `${userId}::excerpt::${excerptId}`;
}

function isValidLang(v: unknown): v is Lang {
  return v === 'ja' || v === 'en' || v === 'ko';
}

export function isExcerptsTableMissingError(err: unknown): boolean {
  const msg = String(
    err && typeof err === 'object' && 'message' in err
      ? (err as { message?: unknown }).message
      : err ?? '',
  ).toLowerCase();
  const code = String(
    err && typeof err === 'object' && 'code' in err ? (err as { code?: unknown }).code : '',
  ).toUpperCase();
  if (code === '42P01' || code === 'PGRST205') return true;
  return (
    (msg.includes('excerpts') || msg.includes('excerpt_words')) &&
    (msg.includes('does not exist') ||
      msg.includes('could not find the table') ||
      msg.includes('schema cache'))
  );
}

export function isExcerptPinnedColumnMissingError(err: unknown): boolean {
  const msg = String(
    err && typeof err === 'object' && 'message' in err
      ? (err as { message?: unknown }).message
      : err ?? '',
  ).toLowerCase();
  const code = String(
    err && typeof err === 'object' && 'code' in err ? (err as { code?: unknown }).code : '',
  ).toUpperCase();
  if (!msg.includes('pinned')) return false;
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the') ||
    msg.includes('schema cache')
  );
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

function normalizeCloudGrammarNotes(raw: unknown): GrammarNote[] {
  if (!Array.isArray(raw)) return [];
  const list: GrammarNote[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const point = typeof obj.point === 'string' ? obj.point.trim() : '';
    const explanation =
      typeof obj.explanation === 'string' ? obj.explanation.replace(/\r\n/g, '\n').trim() : '';
    if (!point && !explanation) continue;
    list.push({
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : createId('gn'),
      point,
      explanation,
    });
  }
  return list;
}

/**
 * Hydrate a Supabase `words` row into a complete TriLex `VocabItem`.
 * Preserves Postgres `row.id` as `cloudId` for relational joins (e.g. `excerpt_words`).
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
  const parsedPos = normalizePosList(data.pos);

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
    ...(parsedPos.length > 0 ? { pos: parsedPos } : {}),
    meta: normalizeMeta(lang, data.meta),
    fsrs: normalizeFsrs(data.fsrs, createdAt),
    createdAt,
    updatedAt,
    ...(needsCompletion ? { needs_completion: true } : {}),
    ...(row.id ? { cloudId: row.id } : {}),
  };
}

/**
 * Convert a `VocabItem` into the Supabase `words` table payload.
 * Strips client-only `cloudId` from `data` JSONB to preserve exact external JSON compatibility.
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
  const cleaned: VocabItem = { ...item };
  if (!cleaned.needs_completion && 'needs_completion' in cleaned) {
    delete cleaned.needs_completion;
  }
  if ('cloudId' in cleaned) {
    delete cleaned.cloudId;
  }

  return {
    user_id: userId,
    language: item.lang,
    word: (wordOverride ?? item.term).trim(),
    data: cleaned,
    created_at: new Date(item.createdAt || Date.now()).toISOString(),
    updated_at: new Date(item.updatedAt || Date.now()).toISOString(),
  };
}

export function hydrateCloudRowToExcerptItem(row: CloudExcerptRow): ExcerptItem | null {
  if (!row.id || !isValidLang(row.language)) return null;
  const originalText =
    typeof row.original_text === 'string' ? row.original_text.replace(/\r\n/g, '\n').trim() : '';
  if (!originalText) return null;

  const createdMs = Date.parse(row.created_at);
  const updatedMs = Date.parse(row.updated_at);
  const createdAt = Number.isFinite(createdMs) ? createdMs : Date.now();
  const updatedAt = Number.isFinite(updatedMs) ? updatedMs : createdAt;

  return {
    id: row.id,
    lang: row.language,
    title: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : undefined,
    originalText,
    translation:
      typeof row.translation === 'string' && row.translation.trim()
        ? row.translation.replace(/\r\n/g, '\n').trim()
        : undefined,
    source: typeof row.source === 'string' && row.source.trim() ? row.source.trim() : undefined,
    note:
      typeof row.note === 'string' && row.note.trim()
        ? row.note.replace(/\r\n/g, '\n').trim()
        : undefined,
    tags: Array.isArray(row.tags)
      ? Array.from(new Set(row.tags.map((t) => String(t).trim()).filter(Boolean)))
      : [],
    grammarNotes: normalizeCloudGrammarNotes(row.grammar_notes),
    pinned: Boolean(row.pinned),
    createdAt,
    updatedAt,
  };
}

export function excerptItemToCloudRow(
  userId: string,
  item: ExcerptItem,
): {
  id: string;
  user_id: string;
  language: Lang;
  title: string | null;
  original_text: string;
  translation: string | null;
  source: string | null;
  note: string | null;
  tags: string[];
  grammar_notes: GrammarNote[];
  pinned: boolean;
  created_at: string;
  updated_at: string;
} {
  return {
    id: item.id,
    user_id: userId,
    language: item.lang,
    title: item.title?.trim() || null,
    original_text: item.originalText,
    translation: item.translation?.trim() || null,
    source: item.source?.trim() || null,
    note: item.note?.trim() || null,
    tags: item.tags,
    grammar_notes: item.grammarNotes,
    pinned: Boolean(item.pinned),
    created_at: new Date(item.createdAt || Date.now()).toISOString(),
    updated_at: new Date(item.updatedAt || Date.now()).toISOString(),
  };
}

async function upsertExcerptsRowsCompat(
  client: SupabaseClient,
  userId: string,
  items: ExcerptItem[],
): Promise<{ error: { message?: string; code?: string } | null }> {
  const rows = items.map((ex) => excerptItemToCloudRow(userId, ex));
  const { error } = await client.from('excerpts').upsert(rows, { onConflict: 'id' });
  if (error && isExcerptPinnedColumnMissingError(error)) {
    const legacyRows = rows.map(({ pinned: _ignored, ...rest }) => rest);
    const retry = await client.from('excerpts').upsert(legacyRows, { onConflict: 'id' });
    return { error: retry.error };
  }
  return { error };
}

/**
 * Queue local vocab mutations into IndexedDB `syncQueue`.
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

/**
 * Queue local excerpt mutations into IndexedDB `excerptSyncQueue`.
 */
export async function enqueueExcerptMutationForUser(
  userId: string,
  event: ExcerptMutationEvent,
): Promise<void> {
  const records: ExcerptSyncQueueRecord[] = [];
  if (event.type === 'upsert') {
    for (const entry of event.entries) {
      records.push({
        key: makeExcerptQueueKey(userId, entry.excerpt.id),
        userId,
        op: 'upsert',
        excerptId: entry.excerpt.id,
        excerpt: entry.excerpt,
        wordRefs: entry.wordRefs,
        updatedAt: entry.excerpt.updatedAt,
      });
    }
  } else if (event.type === 'delete') {
    for (const entry of event.entries) {
      records.push({
        key: makeExcerptQueueKey(userId, entry.excerptId),
        userId,
        op: 'delete',
        excerptId: entry.excerptId,
        updatedAt: entry.updatedAt,
      });
    }
  } else if (event.type === 'replaceAll') {
    for (const entry of event.removed) {
      records.push({
        key: makeExcerptQueueKey(userId, entry.excerptId),
        userId,
        op: 'delete',
        excerptId: entry.excerptId,
        updatedAt: entry.updatedAt,
      });
    }
    for (const entry of event.entries) {
      records.push({
        key: makeExcerptQueueKey(userId, entry.excerpt.id),
        userId,
        op: 'upsert',
        excerptId: entry.excerpt.id,
        excerpt: entry.excerpt,
        wordRefs: entry.wordRefs,
        updatedAt: entry.excerpt.updatedAt,
      });
    }
  }

  if (records.length > 0) {
    await db.excerptSyncQueue.bulkPut(records);
  }
}

export async function countPendingMutations(userId: string): Promise<number> {
  const [wordCount, excerptCount] = await Promise.all([
    db.syncQueue.where('userId').equals(userId).count(),
    db.excerptSyncQueue.where('userId').equals(userId).count(),
  ]);
  return wordCount + excerptCount;
}

export async function getLastCloudSyncAt(): Promise<number | undefined> {
  return getMetaValue<number>(META_LAST_SYNC_AT);
}

/**
 * Sync cloud `excerpt_words` for a set of excerpts to match desired cloud `word_id` UUIDs.
 */
async function syncCloudExcerptWordsForBatch(
  client: SupabaseClient,
  desiredByExcerptId: Map<string, Set<string>>,
): Promise<void> {
  const excerptIds = Array.from(desiredByExcerptId.keys());
  if (excerptIds.length === 0) return;

  const { data: existingRows, error: fetchErr } = await client
    .from('excerpt_words')
    .select('excerpt_id, word_id')
    .in('excerpt_id', excerptIds);
  if (fetchErr) {
    throw new Error(fetchErr.message || '读取云端摘录关联词失败');
  }

  const existingByExcerpt = new Map<string, Set<string>>();
  for (const row of (existingRows ?? []) as CloudExcerptWordRow[]) {
    let set = existingByExcerpt.get(row.excerpt_id);
    if (!set) {
      set = new Set<string>();
      existingByExcerpt.set(row.excerpt_id, set);
    }
    set.add(row.word_id);
  }

  const toInsert: Array<{ excerpt_id: string; word_id: string }> = [];
  const toDelete: Array<{ excerpt_id: string; word_id: string }> = [];

  for (const [excerptId, desiredSet] of desiredByExcerptId.entries()) {
    const existingSet = existingByExcerpt.get(excerptId) ?? new Set<string>();
    for (const wid of desiredSet) {
      if (!existingSet.has(wid)) {
        toInsert.push({ excerpt_id: excerptId, word_id: wid });
      }
    }
    for (const wid of existingSet) {
      if (!desiredSet.has(wid)) {
        toDelete.push({ excerpt_id: excerptId, word_id: wid });
      }
    }
  }

  for (const del of toDelete) {
    const { error } = await client
      .from('excerpt_words')
      .delete()
      .eq('excerpt_id', del.excerpt_id)
      .eq('word_id', del.word_id);
    if (error) {
      throw new Error(error.message || '移除云端摘录关联词失败');
    }
  }

  const BATCH_SIZE = 100;
  for (let i = 0; i < toInsert.length; i += BATCH_SIZE) {
    const slice = toInsert.slice(i, i + BATCH_SIZE);
    const { error } = await client
      .from('excerpt_words')
      .upsert(slice, { onConflict: 'excerpt_id,word_id', ignoreDuplicates: true });
    if (error) {
      throw new Error(error.message || '写入云端摘录关联词失败');
    }
  }
}

/**
 * Flush all queued offline mutations (words first, then excerpts & excerpt_words) to Supabase.
 */
export async function flushPendingSyncQueue(
  client: SupabaseClient,
  userId: string,
): Promise<{ flushed: number; remaining: number; excerptsTableMissing?: boolean }> {
  const [pendingWords, pendingExcerpts] = await Promise.all([
    db.syncQueue.where('userId').equals(userId).sortBy('updatedAt'),
    db.excerptSyncQueue.where('userId').equals(userId).sortBy('updatedAt'),
  ]);
  const totalPending = pendingWords.length + pendingExcerpts.length;
  if (totalPending === 0) return { flushed: 0, remaining: 0 };

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { flushed: 0, remaining: totalPending };
  }

  let flushed = 0;
  const newlyResolvedCloudIdByKey = new Map<string, string>();
  const newlyResolvedCloudIdByLocalId = new Map<string, string>();

  // 1. Flush words deletes & upserts first so words exist before excerpt_words FK references them
  if (pendingWords.length > 0) {
    const deletes = pendingWords.filter((r) => r.op === 'delete');
    const upserts = pendingWords.filter((r) => r.op === 'upsert' && r.item);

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

    const BATCH_SIZE = 50;
    const cloudIdPatches: Array<{ id: string; cloudId: string }> = [];
    for (let i = 0; i < upserts.length; i += BATCH_SIZE) {
      const slice = upserts.slice(i, i + BATCH_SIZE);
      const rows = slice.map((r) => vocabItemToCloudRow(userId, r.item!, r.word));
      const { data: returnedRows, error } = await client
        .from('words')
        .upsert(rows, { onConflict: 'user_id,language,word' })
        .select('id, language, word');
      if (error) {
        throw new Error(error.message || '写入云端词条失败');
      }
      if (Array.isArray(returnedRows)) {
        const returnedByKey = new Map<string, string>();
        for (const rr of returnedRows as Array<{ id: string; language: Lang; word: string }>) {
          const dk = makeCloudDedupeKey(rr.language, rr.word);
          returnedByKey.set(dk, rr.id);
          newlyResolvedCloudIdByKey.set(dk, rr.id);
        }
        for (const rec of slice) {
          const cid = returnedByKey.get(makeCloudDedupeKey(rec.lang, rec.word));
          if (cid && rec.item) {
            newlyResolvedCloudIdByLocalId.set(rec.item.id, cid);
            cloudIdPatches.push({ id: rec.item.id, cloudId: cid });
          }
        }
      }
      await db.syncQueue.bulkDelete(slice.map((r) => r.key));
      flushed += slice.length;
    }
    if (cloudIdPatches.length > 0) {
      await patchLocalVocabCloudIds(cloudIdPatches);
    }
  }

  // 2. Flush excerpts deletes & upserts (gracefully skipped if excerpts migration hasn't been run yet)
  let excerptsTableMissing = false;
  if (pendingExcerpts.length > 0) {
    try {
      const exDeletes = pendingExcerpts.filter((r) => r.op === 'delete');
      const exUpserts = pendingExcerpts.filter((r) => r.op === 'upsert' && r.excerpt);

      for (const del of exDeletes) {
        const { error } = await client
          .from('excerpts')
          .delete()
          .eq('user_id', userId)
          .eq('id', del.excerptId);
        if (error) {
          if (isExcerptsTableMissingError(error)) {
            excerptsTableMissing = true;
            break;
          }
          throw new Error(error.message || '删除云端摘录失败');
        }
        await db.excerptSyncQueue.delete(del.key);
        flushed += 1;
      }

      if (!excerptsTableMissing && exUpserts.length > 0) {
        // Resolve cloud word UUIDs for any linked wordRefs
        const allLocalVocab = await db.vocab.toArray();
        const localVocabById = new Map(allLocalVocab.map((v) => [v.id, v]));

        let needsRemoteWordLookup = false;
        for (const rec of exUpserts) {
          for (const ref of rec.wordRefs ?? []) {
            const knownCloudId =
              newlyResolvedCloudIdByLocalId.get(ref.localWordId) ??
              localVocabById.get(ref.localWordId)?.cloudId ??
              ref.cloudId ??
              newlyResolvedCloudIdByKey.get(makeCloudDedupeKey(ref.lang, ref.term));
            if (!knownCloudId) {
              needsRemoteWordLookup = true;
              break;
            }
          }
          if (needsRemoteWordLookup) break;
        }

        if (needsRemoteWordLookup) {
          const { data: wordLookupRows } = await client
            .from('words')
            .select('id, language, word')
            .eq('user_id', userId);
          if (Array.isArray(wordLookupRows)) {
            for (const wr of wordLookupRows as Array<{ id: string; language: Lang; word: string }>) {
              newlyResolvedCloudIdByKey.set(makeCloudDedupeKey(wr.language, wr.word), wr.id);
            }
          }
        }

        const BATCH_SIZE = 50;
        for (let i = 0; i < exUpserts.length; i += BATCH_SIZE) {
          const slice = exUpserts.slice(i, i + BATCH_SIZE);
          const { error } = await upsertExcerptsRowsCompat(
            client,
            userId,
            slice.map((r) => r.excerpt!),
          );
          if (error) {
            if (isExcerptsTableMissingError(error)) {
              excerptsTableMissing = true;
              break;
            }
            throw new Error(error.message || '写入云端摘录失败');
          }

          const desiredLinks = new Map<string, Set<string>>();
          for (const rec of slice) {
            const set = new Set<string>();
            for (const ref of rec.wordRefs ?? []) {
              const cid =
                newlyResolvedCloudIdByLocalId.get(ref.localWordId) ??
                localVocabById.get(ref.localWordId)?.cloudId ??
                ref.cloudId ??
                newlyResolvedCloudIdByKey.get(makeCloudDedupeKey(ref.lang, ref.term));
              if (cid) set.add(cid);
            }
            desiredLinks.set(rec.excerptId, set);
          }

          await syncCloudExcerptWordsForBatch(client, desiredLinks);
          await db.excerptSyncQueue.bulkDelete(slice.map((r) => r.key));
          flushed += slice.length;
        }
      }
    } catch (err) {
      if (isExcerptsTableMissingError(err)) {
        excerptsTableMissing = true;
      } else {
        throw err;
      }
    }
  }

  const remaining = await countPendingMutations(userId);
  if (flushed > 0) {
    await setMetaValue(META_LAST_SYNC_AT, Date.now());
  }
  return { flushed, remaining, excerptsTableMissing };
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

async function fetchAllRemoteExcerpts(
  client: SupabaseClient,
  userId: string,
): Promise<{ excerpts: CloudExcerptRow[]; links: CloudExcerptWordRow[]; pinnedSupported: boolean }> {
  let pinnedSupported = true;
  let exData: unknown[] | null = null;
  let exError: { message?: string; code?: string } | null = null;

  const firstAttempt = await client
    .from('excerpts')
    .select(
      'id, user_id, language, title, original_text, translation, source, note, tags, grammar_notes, pinned, created_at, updated_at',
    )
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });

  if (firstAttempt.error && isExcerptPinnedColumnMissingError(firstAttempt.error)) {
    pinnedSupported = false;
    const fallback = await client
      .from('excerpts')
      .select(
        'id, user_id, language, title, original_text, translation, source, note, tags, grammar_notes, created_at, updated_at',
      )
      .eq('user_id', userId)
      .order('updated_at', { ascending: false });
    exData = fallback.data;
    exError = fallback.error;
  } else {
    exData = firstAttempt.data;
    exError = firstAttempt.error;
  }

  if (exError) {
    throw exError;
  }

  const excerpts = (exData ?? []) as CloudExcerptRow[];
  if (excerpts.length === 0) {
    return { excerpts: [], links: [], pinnedSupported };
  }

  const { data: linkData, error: linkError } = await client
    .from('excerpt_words')
    .select('excerpt_id, word_id, created_at');

  if (linkError) {
    throw linkError;
  }

  return {
    excerpts,
    links: (linkData ?? []) as CloudExcerptWordRow[],
    pinnedSupported,
  };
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
  const loser = localWon ? remote : local;
  const mergedEncounter = Math.max(local.encounterCount, remote.encounterCount);
  const needsEncounterBump = mergedEncounter > base.encounterCount;
  const needsPosCarry =
    (!base.pos || base.pos.length === 0) && Array.isArray(loser.pos) && loser.pos.length > 0;

  const winner: VocabItem =
    needsEncounterBump || needsPosCarry
      ? {
          ...base,
          encounterCount: mergedEncounter,
          ...(needsPosCarry ? { pos: loser.pos } : {}),
          updatedAt: Math.max(local.updatedAt, remote.updatedAt),
          ...(remote.cloudId ? { cloudId: remote.cloudId } : {}),
        }
      : remote.cloudId && base.cloudId !== remote.cloudId
        ? { ...base, cloudId: remote.cloudId }
        : base;

  return { winner, localWon: localWon || needsEncounterBump || needsPosCarry };
}

/**
 * First-login migration & merge for BOTH vocab (`words`) and excerpts (`excerpts` + `excerpt_words`):
 * - Local guest data or same-user cache merges safely with cloud (words by FSRS/updatedAt, excerpts by updatedAt LWW).
 * - Cache from a different cloud account is replaced cleanly so accounts never leak into each other.
 */
export async function migrateAndMergeOnLogin(
  client: SupabaseClient,
  userId: string,
): Promise<CloudSyncSummary> {
  try {
    await flushPendingSyncQueue(client, userId);
  } catch {
    // Continue to pull/merge if queue flush hit transient issue
  }

  const previousOwner = await getMetaValue<string>(META_SESSION_OWNER);
  const lastCloudUser = await getMetaValue<string>(META_LAST_CLOUD_USER);
  const [localItems, localExcerpts, localExcerptLinks] = await Promise.all([
    db.vocab.toArray(),
    db.excerpts.toArray(),
    db.excerptWords.toArray(),
  ]);
  const remoteRows = await fetchAllRemoteRows(client, userId);

  // Preserve pre-merge local wordId -> dedupeKey mapping so guest excerpt links survive word deduplication
  const preMergeLocalWordIdToKey = new Map<string, string>();
  for (const li of localItems) {
    preMergeLocalWordIdToKey.set(li.id, makeCloudDedupeKey(li.lang, li.term));
  }

  const remoteMap = new Map<string, { item: VocabItem; cloudWord: string; cloudId: string }>();
  for (const row of remoteRows) {
    const hydrated = hydrateCloudRowToVocabItem(row);
    if (!hydrated) continue;
    remoteMap.set(makeCloudDedupeKey(hydrated.lang, hydrated.term), {
      item: hydrated,
      cloudWord: row.word,
      cloudId: row.id,
    });
  }

  const localBelongsToDifferentUser =
    (previousOwner && previousOwner !== 'guest' && previousOwner !== userId) ||
    (previousOwner === 'guest' && lastCloudUser && lastCloudUser !== userId);

  const mergedMap = new Map<string, VocabItem>();
  const rowsToUpload: Array<{ item: VocabItem; wordOverride?: string; dedupeKey: string }> = [];
  let downloaded = 0;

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
        rowsToUpload.push({ item: local, dedupeKey: key });
      } else {
        const { winner, localWon } = pickInitialMergeWinner(local, remoteEntry.item);
        mergedMap.set(key, winner);
        if (localWon) {
          rowsToUpload.push({
            item: winner,
            wordOverride: remoteEntry.cloudWord,
            dedupeKey: key,
          });
        }
      }
    }
    for (const key of remoteMap.keys()) {
      if (!localKeys.has(key)) downloaded += 1;
    }
  } else {
    downloaded = remoteMap.size;
  }

  // Upload local-only and local-winning words in batches of 50 & capture returned Postgres UUIDs
  const BATCH_SIZE = 50;
  for (let i = 0; i < rowsToUpload.length; i += BATCH_SIZE) {
    const slice = rowsToUpload.slice(i, i + BATCH_SIZE);
    const payload = slice.map((r) => vocabItemToCloudRow(userId, r.item, r.wordOverride));
    const { data: upsertedRows, error } = await client
      .from('words')
      .upsert(payload, { onConflict: 'user_id,language,word' })
      .select('id, language, word');
    if (error) {
      throw new Error(error.message || '上传本地词库失败');
    }
    if (Array.isArray(upsertedRows)) {
      for (const ur of upsertedRows as Array<{ id: string; language: Lang; word: string }>) {
        const dk = makeCloudDedupeKey(ur.language, ur.word);
        const existing = mergedMap.get(dk);
        if (existing) {
          mergedMap.set(dk, { ...existing, cloudId: ur.id });
        }
      }
    }
  }

  const finalItems = Array.from(mergedMap.values());
  await applyCloudSnapshotToLocal(finalItems);

  // Build post-merge ID maps for excerpt_words translation
  const cloudWordIdToLocalId = new Map<string, string>();
  const dedupeKeyToFinalLocalId = new Map<string, string>();
  const dedupeKeyToCloudId = new Map<string, string>();
  for (const item of finalItems) {
    const dk = makeCloudDedupeKey(item.lang, item.term);
    dedupeKeyToFinalLocalId.set(dk, item.id);
    if (item.cloudId) {
      cloudWordIdToLocalId.set(item.cloudId, item.id);
      dedupeKeyToCloudId.set(dk, item.cloudId);
    }
  }

  // Merge excerpts & excerpt_words (gracefully skipped if excerpts migration hasn't been executed yet)
  let uploadedExcerpts = 0;
  let downloadedExcerpts = 0;
  let totalExcerpts = localExcerpts.length;
  let excerptsTableMissing = false;

  try {
    const { excerpts: remoteExRows, links: remoteLinkRows } = await fetchAllRemoteExcerpts(
      client,
      userId,
    );

    const remoteExMap = new Map<string, ExcerptItem>();
    for (const r of remoteExRows) {
      const hydrated = hydrateCloudRowToExcerptItem(r);
      if (hydrated) remoteExMap.set(hydrated.id, hydrated);
    }

    const remoteLinksByExcerpt = new Map<string, Set<string>>();
    for (const rl of remoteLinkRows) {
      let set = remoteLinksByExcerpt.get(rl.excerpt_id);
      if (!set) {
        set = new Set<string>();
        remoteLinksByExcerpt.set(rl.excerpt_id, set);
      }
      set.add(rl.word_id);
    }

    const localLinksByExcerpt = new Map<string, Set<string>>();
    for (const ll of localExcerptLinks) {
      let set = localLinksByExcerpt.get(ll.excerptId);
      if (!set) {
        set = new Set<string>();
        localLinksByExcerpt.set(ll.excerptId, set);
      }
      set.add(ll.wordId);
    }

    const mergedExMap = new Map<string, ExcerptItem>();
    const finalLocalLinks: ExcerptWordLink[] = [];
    const excerptsToUpload: ExcerptItem[] = [];
    const desiredCloudLinksByExcerpt = new Map<string, Set<string>>();
    const now = Date.now();

    const addLocalLinkPairs = (excerptId: string, localWordIds: Iterable<string>) => {
      const seen = new Set<string>();
      for (const wid of localWordIds) {
        if (seen.has(wid)) continue;
        seen.add(wid);
        finalLocalLinks.push({
          key: makeExcerptWordKey(excerptId, wid),
          excerptId,
          wordId: wid,
          createdAt: now,
        });
      }
    };

    const resolveLocalWordSetToPostMerge = (preMergeWordIds: Iterable<string>) => {
      const postLocalIds = new Set<string>();
      const cloudWordIds = new Set<string>();
      for (const oldWordId of preMergeWordIds) {
        const dk = preMergeLocalWordIdToKey.get(oldWordId);
        if (!dk) continue;
        const postLocalId = dedupeKeyToFinalLocalId.get(dk);
        const cloudId = dedupeKeyToCloudId.get(dk);
        if (postLocalId) postLocalIds.add(postLocalId);
        if (cloudId) cloudWordIds.add(cloudId);
      }
      return { postLocalIds, cloudWordIds };
    };

    if (!localBelongsToDifferentUser) {
      const localExIds = new Set<string>();

      for (const localEx of localExcerpts) {
        localExIds.add(localEx.id);
        const remoteEx = remoteExMap.get(localEx.id);
        const localWordSet = localLinksByExcerpt.get(localEx.id) ?? new Set<string>();
        const { postLocalIds, cloudWordIds } = resolveLocalWordSetToPostMerge(localWordSet);

        if (!remoteEx) {
          mergedExMap.set(localEx.id, localEx);
          excerptsToUpload.push(localEx);
          desiredCloudLinksByExcerpt.set(localEx.id, cloudWordIds);
          addLocalLinkPairs(localEx.id, postLocalIds);
        } else if (localEx.updatedAt > remoteEx.updatedAt) {
          // Local newer wins by updatedAt LWW
          mergedExMap.set(localEx.id, localEx);
          excerptsToUpload.push(localEx);
          desiredCloudLinksByExcerpt.set(localEx.id, cloudWordIds);
          addLocalLinkPairs(localEx.id, postLocalIds);
        } else if (remoteEx.updatedAt > localEx.updatedAt) {
          // Remote newer wins by updatedAt LWW
          mergedExMap.set(remoteEx.id, remoteEx);
          const remoteCloudIds = remoteLinksByExcerpt.get(remoteEx.id) ?? new Set<string>();
          const mappedLocalIds = new Set<string>();
          for (const cid of remoteCloudIds) {
            const lid = cloudWordIdToLocalId.get(cid);
            if (lid) mappedLocalIds.add(lid);
          }
          addLocalLinkPairs(remoteEx.id, mappedLocalIds);
        } else {
          // Exact tie: keep remote excerpt and union links so nothing is lost
          mergedExMap.set(remoteEx.id, remoteEx);
          const remoteCloudIds = remoteLinksByExcerpt.get(remoteEx.id) ?? new Set<string>();
          const unionCloudIds = new Set<string>(remoteCloudIds);
          let hasNewCloudLink = false;
          for (const cid of cloudWordIds) {
            if (!unionCloudIds.has(cid)) {
              unionCloudIds.add(cid);
              hasNewCloudLink = true;
            }
          }
          const unionLocalIds = new Set<string>(postLocalIds);
          for (const cid of unionCloudIds) {
            const lid = cloudWordIdToLocalId.get(cid);
            if (lid) unionLocalIds.add(lid);
          }
          addLocalLinkPairs(remoteEx.id, unionLocalIds);
          if (hasNewCloudLink) {
            desiredCloudLinksByExcerpt.set(remoteEx.id, unionCloudIds);
          }
        }
      }

      // Remote-only excerpts
      for (const [exId, remoteEx] of remoteExMap.entries()) {
        if (localExIds.has(exId)) continue;
        downloadedExcerpts += 1;
        mergedExMap.set(exId, remoteEx);
        const remoteCloudIds = remoteLinksByExcerpt.get(exId) ?? new Set<string>();
        const mappedLocalIds = new Set<string>();
        for (const cid of remoteCloudIds) {
          const lid = cloudWordIdToLocalId.get(cid);
          if (lid) mappedLocalIds.add(lid);
        }
        addLocalLinkPairs(exId, mappedLocalIds);
      }
    } else {
      // Different account: cleanly replace local excerpts with new account's cloud data
      downloadedExcerpts = remoteExMap.size;
      for (const [exId, remoteEx] of remoteExMap.entries()) {
        mergedExMap.set(exId, remoteEx);
        const remoteCloudIds = remoteLinksByExcerpt.get(exId) ?? new Set<string>();
        const mappedLocalIds = new Set<string>();
        for (const cid of remoteCloudIds) {
          const lid = cloudWordIdToLocalId.get(cid);
          if (lid) mappedLocalIds.add(lid);
        }
        addLocalLinkPairs(exId, mappedLocalIds);
      }
    }

    // Upload local-only & local-winning excerpts
    for (let i = 0; i < excerptsToUpload.length; i += BATCH_SIZE) {
      const slice = excerptsToUpload.slice(i, i + BATCH_SIZE);
      const { error } = await upsertExcerptsRowsCompat(client, userId, slice);
      if (error) {
        throw new Error(error.message || '上传本地摘录失败');
      }
    }
    uploadedExcerpts = excerptsToUpload.length;

    if (desiredCloudLinksByExcerpt.size > 0) {
      await syncCloudExcerptWordsForBatch(client, desiredCloudLinksByExcerpt);
    }

    const finalExcerpts = Array.from(mergedExMap.values());
    totalExcerpts = finalExcerpts.length;
    await applyCloudExcerptsSnapshotToLocal(finalExcerpts, finalLocalLinks);
  } catch (err) {
    if (isExcerptsTableMissingError(err)) {
      excerptsTableMissing = true;
    } else {
      throw err;
    }
  }

  await setMetaValue(META_SESSION_OWNER, userId);
  await setMetaValue(META_LAST_CLOUD_USER, userId);
  await setMetaValue(META_LAST_SYNC_AT, Date.now());

  return {
    uploaded: rowsToUpload.length,
    downloaded,
    total: finalItems.length,
    uploadedExcerpts,
    downloadedExcerpts,
    totalExcerpts,
    excerptsTableMissing,
  };
}

function areExcerptsSnapshotsEqual(
  prevEx: ExcerptItem[],
  nextEx: ExcerptItem[],
  prevLinks: ExcerptWordLink[],
  nextLinks: ExcerptWordLink[],
): boolean {
  if (prevEx.length !== nextEx.length || prevLinks.length !== nextLinks.length) return false;
  const prevExMap = new Map(prevEx.map((e) => [e.id, e]));
  for (const n of nextEx) {
    const p = prevExMap.get(n.id);
    if (
      !p ||
      p.updatedAt !== n.updatedAt ||
      p.lang !== n.lang ||
      p.title !== n.title ||
      p.originalText !== n.originalText ||
      p.translation !== n.translation ||
      p.source !== n.source ||
      p.note !== n.note ||
      Boolean(p.pinned) !== Boolean(n.pinned) ||
      p.tags.length !== n.tags.length ||
      p.grammarNotes.length !== n.grammarNotes.length
    ) {
      return false;
    }
    for (let i = 0; i < n.grammarNotes.length; i += 1) {
      if (
        p.grammarNotes[i].id !== n.grammarNotes[i].id ||
        p.grammarNotes[i].point !== n.grammarNotes[i].point ||
        p.grammarNotes[i].explanation !== n.grammarNotes[i].explanation
      ) {
        return false;
      }
    }
  }
  const prevLinkKeys = new Set(prevLinks.map((l) => l.key));
  for (const nl of nextLinks) {
    if (!prevLinkKeys.has(nl.key)) return false;
  }
  return true;
}

/**
 * Ongoing sync (Review/Library/Excerpts tab entry, reconnect, manual refresh, pre-export):
 * 1. Flushes pending offline mutations (words + excerpts).
 * 2. Pulls latest rows from Supabase `words`, `excerpts`, and `excerpt_words`.
 * 3. Reconciles by `updatedAt` (last-write-wins) while honoring any still-pending offline queue ops.
 */
export async function pullLatestFromCloud(
  client: SupabaseClient,
  userId: string,
): Promise<{ total: number; totalExcerpts: number; changed: boolean; pushed: number; excerptsTableMissing?: boolean }> {
  let pushed = 0;
  try {
    const res = await flushPendingSyncQueue(client, userId);
    pushed = res.flushed;
  } catch {
    // Keep queue intact and attempt pull
  }

  // 1. Pull & reconcile words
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
      if (remoteItem.updatedAt > pending.updatedAt) {
        mergedMap.set(key, remoteItem);
        staleQueueKeysToClear.push(pending.key);
      } else if (pending.op === 'upsert' && pending.item) {
        mergedMap.set(key, { ...pending.item, cloudId: row.id });
      }
    } else {
      mergedMap.set(key, remoteItem);
    }
  }

  for (const [key, pending] of pendingMap.entries()) {
    if (!mergedMap.has(key) && pending.op === 'upsert' && pending.item) {
      mergedMap.set(key, pending.item);
    }
  }

  if (staleQueueKeysToClear.length > 0) {
    await db.syncQueue.bulkDelete(staleQueueKeysToClear);
  }

  const nextItems = Array.from(mergedMap.values());

  let vocabChanged = nextItems.length !== localItems.length;
  if (!vocabChanged) {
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
        !arePosListsEqual(prev.pos, item.pos) ||
        Boolean(prev.needs_completion) !== Boolean(item.needs_completion) ||
        prev.cloudId !== item.cloudId
      ) {
        vocabChanged = true;
        break;
      }
    }
  }

  if (vocabChanged) {
    await applyCloudSnapshotToLocal(nextItems);
  }

  // Build maps for excerpt_words translation
  const cloudWordIdToLocalId = new Map<string, string>();
  const dedupeKeyToLocalId = new Map<string, string>();
  const validLocalWordIds = new Set<string>();
  for (const item of nextItems) {
    validLocalWordIds.add(item.id);
    dedupeKeyToLocalId.set(makeCloudDedupeKey(item.lang, item.term), item.id);
    if (item.cloudId) {
      cloudWordIdToLocalId.set(item.cloudId, item.id);
    }
  }

  // 2. Pull & reconcile excerpts + excerpt_words
  let excerptsChanged = false;
  let totalExcerpts = 0;
  let excerptsTableMissing = false;

  try {
    const {
      excerpts: remoteExRows,
      links: remoteLinkRows,
      pinnedSupported,
    } = await fetchAllRemoteExcerpts(client, userId);
    const localExById = new Map((await db.excerpts.toArray()).map((e) => [e.id, e]));
    const pendingExList = await db.excerptSyncQueue.where('userId').equals(userId).toArray();
    const pendingExMap = new Map<string, ExcerptSyncQueueRecord>();
    for (const p of pendingExList) {
      pendingExMap.set(p.excerptId, p);
    }

    const remoteLinksByExcerpt = new Map<string, string[]>();
    for (const rl of remoteLinkRows) {
      const localWordId = cloudWordIdToLocalId.get(rl.word_id);
      if (!localWordId) continue;
      const arr = remoteLinksByExcerpt.get(rl.excerpt_id) ?? [];
      arr.push(localWordId);
      remoteLinksByExcerpt.set(rl.excerpt_id, arr);
    }

    const mergedExMap = new Map<string, ExcerptItem>();
    const nextLinks: ExcerptWordLink[] = [];
    const staleExQueueKeys: string[] = [];
    const now = Date.now();

    const pushLinksForExcerpt = (excerptId: string, wordIds: string[]) => {
      const seen = new Set<string>();
      for (const wid of wordIds) {
        if (!validLocalWordIds.has(wid) || seen.has(wid)) continue;
        seen.add(wid);
        nextLinks.push({
          key: makeExcerptWordKey(excerptId, wid),
          excerptId,
          wordId: wid,
          createdAt: now,
        });
      }
    };

    for (const row of remoteExRows) {
      const hydratedRemote = hydrateCloudRowToExcerptItem(row);
      if (!hydratedRemote) continue;
      // Preserve local pin state when remote DB has not yet added the `pinned` column
      const remoteEx: ExcerptItem = pinnedSupported
        ? hydratedRemote
        : { ...hydratedRemote, pinned: Boolean(localExById.get(hydratedRemote.id)?.pinned) };
      const pending = pendingExMap.get(remoteEx.id);

      if (pending) {
        if (remoteEx.updatedAt > pending.updatedAt) {
          mergedExMap.set(remoteEx.id, remoteEx);
          pushLinksForExcerpt(remoteEx.id, remoteLinksByExcerpt.get(remoteEx.id) ?? []);
          staleExQueueKeys.push(pending.key);
        } else if (pending.op === 'upsert' && pending.excerpt) {
          mergedExMap.set(remoteEx.id, pending.excerpt);
          pushLinksForExcerpt(
            remoteEx.id,
            (pending.wordRefs ?? [])
              .map((r) =>
                validLocalWordIds.has(r.localWordId)
                  ? r.localWordId
                  : dedupeKeyToLocalId.get(makeCloudDedupeKey(r.lang, r.term)) ?? '',
              )
              .filter(Boolean),
          );
        }
        // If pending.op === 'delete' and pending.updatedAt >= remoteEx.updatedAt, omit
      } else {
        mergedExMap.set(remoteEx.id, remoteEx);
        pushLinksForExcerpt(remoteEx.id, remoteLinksByExcerpt.get(remoteEx.id) ?? []);
      }
    }

    for (const [exId, pending] of pendingExMap.entries()) {
      if (!mergedExMap.has(exId) && pending.op === 'upsert' && pending.excerpt) {
        mergedExMap.set(exId, pending.excerpt);
        pushLinksForExcerpt(
          exId,
          (pending.wordRefs ?? [])
            .map((r) =>
              validLocalWordIds.has(r.localWordId)
                ? r.localWordId
                : dedupeKeyToLocalId.get(makeCloudDedupeKey(r.lang, r.term)) ?? '',
            )
            .filter(Boolean),
        );
      }
    }

    if (staleExQueueKeys.length > 0) {
      await db.excerptSyncQueue.bulkDelete(staleExQueueKeys);
    }

    const nextExcerpts = Array.from(mergedExMap.values());
    totalExcerpts = nextExcerpts.length;

    const [prevExcerpts, prevLinks] = await Promise.all([
      db.excerpts.toArray(),
      db.excerptWords.toArray(),
    ]);

    if (!areExcerptsSnapshotsEqual(prevExcerpts, nextExcerpts, prevLinks, nextLinks)) {
      excerptsChanged = true;
      await applyCloudExcerptsSnapshotToLocal(nextExcerpts, nextLinks);
    }
  } catch (err) {
    if (isExcerptsTableMissingError(err)) {
      excerptsTableMissing = true;
      totalExcerpts = await db.excerpts.count();
    } else {
      throw err;
    }
  }

  await setMetaValue(META_SESSION_OWNER, userId);
  await setMetaValue(META_LAST_CLOUD_USER, userId);
  await setMetaValue(META_LAST_SYNC_AT, Date.now());

  return {
    total: nextItems.length,
    totalExcerpts,
    changed: vocabChanged || excerptsChanged,
    pushed,
    excerptsTableMissing,
  };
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
