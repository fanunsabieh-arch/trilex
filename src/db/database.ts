import Dexie from 'dexie';
import type { Table } from 'dexie';
import { createInitialFsrs } from '../services/fsrsService';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type ContextEntry,
  type FsrsRating,
  type JaMeta,
  type KoMeta,
  type Lang,
  type ReviewLogEntry,
  type VocabItem,
  type WordStatus,
} from '../types/vocab';
import { getLocalDayKey, normalizeTerm } from '../utils/langUtils';
import { createSeedVocabItems } from './seedData';

interface MetaRecord {
  key: string;
  value: unknown;
}

export interface DictCacheRecord {
  key: string;
  cachedAt: number;
  payload: unknown;
}

export interface SyncQueueRecord {
  key: string; // `${userId}::${lang}::${normalizedWord}`
  userId: string;
  op: 'upsert' | 'delete';
  lang: Lang;
  word: string;
  item?: VocabItem;
  updatedAt: number;
}

export type VocabMutationEvent =
  | { type: 'upsert'; items: VocabItem[] }
  | { type: 'delete'; entries: Array<{ lang: Lang; word: string; updatedAt: number }> }
  | {
      type: 'replaceAll';
      items: VocabItem[];
      removed: Array<{ lang: Lang; word: string; updatedAt: number }>;
    };

type VocabMutationListener = (event: VocabMutationEvent) => void;
const mutationListeners = new Set<VocabMutationListener>();

export function subscribeVocabMutations(listener: VocabMutationListener): () => void {
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

function emitVocabMutation(event: VocabMutationEvent): void {
  for (const listener of mutationListeners) {
    try {
      listener(event);
    } catch {
      // Never let sync listeners break local DB writes
    }
  }
}

class TriLexDB extends Dexie {
  vocab!: Table<VocabItem, string>;
  reviewLogs!: Table<ReviewLogEntry, number>;
  meta!: Table<MetaRecord, string>;
  dictCache!: Table<DictCacheRecord, string>;
  syncQueue!: Table<SyncQueueRecord, string>;

  constructor() {
    super('TriLexDB');
    this.version(1).stores({
      vocab: 'id, lang, status, term, encounterCount, createdAt, updatedAt, fsrs.due, *tags, *linkedIds',
      reviewLogs: '++id, vocabId, lang, rating, reviewedAt, dayKey',
      meta: 'key',
    });
    this.version(2).stores({
      vocab: 'id, lang, status, term, encounterCount, createdAt, updatedAt, fsrs.due, *tags, *linkedIds',
      reviewLogs: '++id, vocabId, lang, rating, reviewedAt, dayKey',
      meta: 'key',
      dictCache: 'key, cachedAt',
    });
    this.version(3).stores({
      vocab: 'id, lang, status, term, encounterCount, createdAt, updatedAt, fsrs.due, *tags, *linkedIds',
      reviewLogs: '++id, vocabId, lang, rating, reviewedAt, dayKey',
      meta: 'key',
      dictCache: 'key, cachedAt',
      syncQueue: 'key, userId, updatedAt',
    });
  }
}

export const db = new TriLexDB();

export async function getMetaValue<T>(key: string): Promise<T | undefined> {
  const rec = await db.meta.get(key);
  return rec ? (rec.value as T) : undefined;
}

export async function setMetaValue(key: string, value: unknown): Promise<void> {
  await db.meta.put({ key, value });
}

/**
 * Replace local vocab cache from a cloud pull/merge without re-emitting local mutation events.
 */
export async function applyCloudSnapshotToLocal(items: VocabItem[]): Promise<void> {
  await db.transaction('rw', db.vocab, db.meta, async () => {
    await db.vocab.clear();
    if (items.length > 0) {
      await db.vocab.bulkPut(items);
    }
    await db.meta.put({ key: 'seeded_v1', value: true });
  });
}

export function createId(prefix: string = 'w'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

let seedPromise: Promise<void> | null = null;

/**
 * Seeds curated starter items once on first install.
 */
export async function ensureInitialized(): Promise<void> {
  if (!seedPromise) {
    seedPromise = (async () => {
      const seededFlag = await db.meta.get('seeded_v1');
      if (!seededFlag) {
        const existingCount = await db.vocab.count();
        if (existingCount === 0) {
          const seeds = createSeedVocabItems();
          await db.vocab.bulkPut(seeds);
        }
        await db.meta.put({ key: 'seeded_v1', value: true });
      }
      // Request persistent storage silently (helps iOS/Safari retain IndexedDB)
      if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
        navigator.storage.persist().catch(() => {});
      }
    })();
  }
  return seedPromise;
}

export async function resetDemoData(): Promise<void> {
  const now = Date.now();
  const prevItems = await db.vocab.toArray();
  const nextSeeds = createSeedVocabItems();
  await db.transaction('rw', db.vocab, db.reviewLogs, db.meta, async () => {
    await db.vocab.clear();
    await db.reviewLogs.clear();
    await db.vocab.bulkPut(nextSeeds);
    await db.meta.put({ key: 'seeded_v1', value: true });
  });
  const nextKeys = new Set(nextSeeds.map((i) => `${i.lang}::${normalizeTerm(i.term, i.lang)}`));
  const removed = prevItems
    .filter((i) => !nextKeys.has(`${i.lang}::${normalizeTerm(i.term, i.lang)}`))
    .map((i) => ({ lang: i.lang, word: i.term.trim(), updatedAt: now }));
  emitVocabMutation({ type: 'replaceAll', items: nextSeeds, removed });
}

export async function clearAllVocabData(): Promise<void> {
  const now = Date.now();
  const prevItems = await db.vocab.toArray();
  await db.transaction('rw', db.vocab, db.reviewLogs, db.meta, async () => {
    await db.vocab.clear();
    await db.reviewLogs.clear();
    await db.meta.put({ key: 'seeded_v1', value: true });
  });
  emitVocabMutation({
    type: 'replaceAll',
    items: [],
    removed: prevItems.map((i) => ({ lang: i.lang, word: i.term.trim(), updatedAt: now })),
  });
}

export async function loadSettings(): Promise<AppSettings> {
  const rec = await db.meta.get('app_settings');
  if (rec && rec.value && typeof rec.value === 'object') {
    return { ...DEFAULT_APP_SETTINGS, ...(rec.value as Partial<AppSettings>) };
  }
  return DEFAULT_APP_SETTINGS;
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await loadSettings();
  const next: AppSettings = { ...current, ...patch };
  await db.meta.put({ key: 'app_settings', value: next });
  if (patch.theme) {
    try {
      localStorage.setItem('trilex-theme', patch.theme);
    } catch {
      // Ignore private browsing storage error
    }
  }
  return next;
}

/**
 * Find an existing item in the same language matching term, kanji, reading, or baseForm.
 */
export async function findDuplicateInLang(lang: Lang, term: string): Promise<VocabItem | undefined> {
  const norm = normalizeTerm(term, lang);
  if (!norm) return undefined;

  const sameLang = await db.vocab.where('lang').equals(lang).toArray();
  return sameLang.find((item) => {
    if (normalizeTerm(item.term, lang) === norm) return true;
    if (lang === 'ja') {
      const m = item.meta as JaMeta;
      if (m.kanji && normalizeTerm(m.kanji, lang) === norm) return true;
    }
    if (lang === 'ko') {
      const m = item.meta as KoMeta;
      if (m.baseForm && normalizeTerm(m.baseForm, lang) === norm) return true;
    }
    return false;
  });
}

export interface CaptureWordInput {
  lang: Lang;
  term: string;
  meaning: string;
  status: WordStatus;
  meta: VocabItem['meta'];
  context?: {
    sentence: string;
    translation?: string;
    source?: string;
  };
  tags?: string[];
  linkedIds?: string[];
}

export interface CaptureResult {
  item: VocabItem;
  wasDuplicate: boolean;
}

/**
 * Quick capture with automatic duplicate detection (encounterCount + 1 & context append)
 * and atomic bidirectional cognate linking.
 */
export async function captureWord(input: CaptureWordInput): Promise<CaptureResult> {
  const now = Date.now();
  const trimmedTerm = input.term.trim();
  const trimmedMeaning = input.meaning.trim();
  const existing = await findDuplicateInLang(input.lang, trimmedTerm);

  const newContext: ContextEntry | null =
    input.context && input.context.sentence.trim()
      ? {
          id: createId('ctx'),
          sentence: input.context.sentence.trim(),
          translation: input.context.translation?.trim() || undefined,
          source: input.context.source?.trim() || undefined,
          addedAt: now,
        }
      : null;

  if (existing) {
    const mergedTags = Array.from(new Set([...existing.tags, ...(input.tags ?? [])].filter(Boolean)));
    const mergedContexts = newContext
      ? existing.contexts.some((c) => c.sentence === newContext.sentence)
        ? existing.contexts
        : [newContext, ...existing.contexts]
      : existing.contexts;

    const mergedLinkedIds = Array.from(
      new Set([...existing.linkedIds, ...(input.linkedIds ?? [])].filter((id) => id !== existing.id)),
    );

    const updated: VocabItem = {
      ...existing,
      meaning: existing.meaning || trimmedMeaning,
      encounterCount: existing.encounterCount + 1,
      contexts: mergedContexts,
      tags: mergedTags,
      linkedIds: mergedLinkedIds,
      // If archived word is encountered again, gently revive to inbox so user notices
      status: existing.status === 'archived' ? 'inbox' : existing.status,
      updatedAt: now,
    };

    let affectedPeers: VocabItem[] = [];
    await db.transaction('rw', db.vocab, async () => {
      await db.vocab.put(updated);
      affectedPeers = await syncBidirectionalLinksInTx(
        updated.id,
        existing.linkedIds,
        updated.linkedIds,
        now,
      );
    });

    emitVocabMutation({ type: 'upsert', items: [updated, ...affectedPeers] });
    return { item: updated, wasDuplicate: true };
  }

  const id = createId('w');
  const validLinkedIds = Array.from(new Set((input.linkedIds ?? []).filter((lid) => lid !== id)));

  const item: VocabItem = {
    id,
    lang: input.lang,
    term: trimmedTerm,
    meaning: trimmedMeaning,
    status: input.status,
    encounterCount: 1,
    contexts: newContext ? [newContext] : [],
    linkedIds: validLinkedIds,
    tags: Array.from(new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))),
    meta: input.meta,
    fsrs: createInitialFsrs(now),
    createdAt: now,
    updatedAt: now,
  };

  let affectedPeers: VocabItem[] = [];
  await db.transaction('rw', db.vocab, async () => {
    await db.vocab.add(item);
    affectedPeers = await syncBidirectionalLinksInTx(item.id, [], validLinkedIds, now);
  });

  emitVocabMutation({ type: 'upsert', items: [item, ...affectedPeers] });
  return { item, wasDuplicate: false };
}

async function syncBidirectionalLinksInTx(
  selfId: string,
  prevLinks: string[],
  nextLinks: string[],
  now: number,
): Promise<VocabItem[]> {
  const prevSet = new Set(prevLinks);
  const nextSet = new Set(nextLinks);

  const added = nextLinks.filter((id) => !prevSet.has(id) && id !== selfId);
  const removed = prevLinks.filter((id) => !nextSet.has(id) && id !== selfId);
  const affected: VocabItem[] = [];

  for (const targetId of added) {
    const other = await db.vocab.get(targetId);
    if (other && !other.linkedIds.includes(selfId)) {
      const nextOther: VocabItem = {
        ...other,
        linkedIds: [...other.linkedIds, selfId],
        updatedAt: now,
      };
      await db.vocab.put(nextOther);
      affected.push(nextOther);
    }
  }

  for (const targetId of removed) {
    const other = await db.vocab.get(targetId);
    if (other && other.linkedIds.includes(selfId)) {
      const nextOther: VocabItem = {
        ...other,
        linkedIds: other.linkedIds.filter((id) => id !== selfId),
        updatedAt: now,
      };
      await db.vocab.put(nextOther);
      affected.push(nextOther);
    }
  }

  return affected;
}

export async function updateVocabItem(
  id: string,
  patch: Partial<Omit<VocabItem, 'id' | 'createdAt'>>,
): Promise<VocabItem | undefined> {
  const now = Date.now();
  const txResult = await db.transaction('rw', db.vocab, async () => {
    const current = await db.vocab.get(id);
    if (!current) return null;

    const nextLinkedIds = patch.linkedIds
      ? Array.from(new Set(patch.linkedIds.filter((lid) => lid !== id)))
      : current.linkedIds;

    const updatedItem: VocabItem = {
      ...current,
      ...patch,
      linkedIds: nextLinkedIds,
      updatedAt: now,
    };
    if (!updatedItem.needs_completion && 'needs_completion' in updatedItem) {
      delete updatedItem.needs_completion;
    }

    await db.vocab.put(updatedItem);

    const affectedPeers = patch.linkedIds
      ? await syncBidirectionalLinksInTx(id, current.linkedIds, nextLinkedIds, now)
      : [];

    return {
      updatedItem,
      prevLang: current.lang,
      prevTerm: current.term,
      affectedPeers,
    };
  });

  if (txResult) {
    const { updatedItem, prevLang, prevTerm, affectedPeers } = txResult;
    if (
      prevLang !== updatedItem.lang ||
      normalizeTerm(prevTerm, prevLang) !== normalizeTerm(updatedItem.term, updatedItem.lang)
    ) {
      emitVocabMutation({
        type: 'delete',
        entries: [{ lang: prevLang, word: prevTerm.trim(), updatedAt: now }],
      });
    }
    emitVocabMutation({ type: 'upsert', items: [updatedItem, ...affectedPeers] });
    return updatedItem;
  }

  return undefined;
}

export async function toggleBidirectionalLink(idA: string, idB: string): Promise<boolean> {
  if (idA === idB) return false;
  const now = Date.now();
  let isNowLinked = false;
  let updatedPair: VocabItem[] = [];

  await db.transaction('rw', db.vocab, async () => {
    const a = await db.vocab.get(idA);
    const b = await db.vocab.get(idB);
    if (!a || !b) return;

    const alreadyLinked = a.linkedIds.includes(idB);
    if (alreadyLinked) {
      const nextA: VocabItem = {
        ...a,
        linkedIds: a.linkedIds.filter((x) => x !== idB),
        updatedAt: now,
      };
      const nextB: VocabItem = {
        ...b,
        linkedIds: b.linkedIds.filter((x) => x !== idA),
        updatedAt: now,
      };
      await db.vocab.put(nextA);
      await db.vocab.put(nextB);
      updatedPair = [nextA, nextB];
      isNowLinked = false;
    } else {
      const nextA: VocabItem = {
        ...a,
        linkedIds: Array.from(new Set([...a.linkedIds, idB])),
        updatedAt: now,
      };
      const nextB: VocabItem = {
        ...b,
        linkedIds: Array.from(new Set([...b.linkedIds, idA])),
        updatedAt: now,
      };
      await db.vocab.put(nextA);
      await db.vocab.put(nextB);
      updatedPair = [nextA, nextB];
      isNowLinked = true;
    }
  });

  if (updatedPair.length > 0) {
    emitVocabMutation({ type: 'upsert', items: updatedPair });
  }

  return isNowLinked;
}

export async function setVocabStatus(id: string, status: WordStatus): Promise<void> {
  const now = Date.now();
  const current = await db.vocab.get(id);
  if (!current) return;

  // When promoting from inbox to active and due is in the future or uninitialized, make it ready to study
  const nextFsrs =
    current.status === 'inbox' && status === 'active' && current.fsrs.reps === 0
      ? { ...current.fsrs, due: Math.min(current.fsrs.due, now) }
      : current.fsrs;

  const updated: VocabItem = {
    ...current,
    status,
    fsrs: nextFsrs,
    updatedAt: now,
  };
  await db.vocab.put(updated);
  emitVocabMutation({ type: 'upsert', items: [updated] });
}

export async function bumpEncounterAndAddContext(
  id: string,
  context?: { sentence: string; translation?: string; source?: string },
): Promise<VocabItem | undefined> {
  const now = Date.now();
  const current = await db.vocab.get(id);
  if (!current) return undefined;

  const trimmedSentence = context?.sentence?.trim();
  const nextContexts = trimmedSentence
    ? current.contexts.some((c) => c.sentence === trimmedSentence)
      ? current.contexts
      : [
          {
            id: createId('ctx'),
            sentence: trimmedSentence,
            translation: context?.translation?.trim() || undefined,
            source: context?.source?.trim() || undefined,
            addedAt: now,
          },
          ...current.contexts,
        ]
    : current.contexts;

  const updated: VocabItem = {
    ...current,
    encounterCount: current.encounterCount + 1,
    contexts: nextContexts,
    status: current.status === 'archived' ? 'inbox' : current.status,
    updatedAt: now,
  };
  await db.vocab.put(updated);
  emitVocabMutation({ type: 'upsert', items: [updated] });
  return updated;
}

const DEFAULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export async function getCachedDictLookup<T>(
  key: string,
  ttlMs: number = DEFAULT_CACHE_TTL_MS,
): Promise<T | null> {
  try {
    const rec = await db.dictCache.get(key);
    if (!rec) return null;
    if (Date.now() - rec.cachedAt > ttlMs) {
      await db.dictCache.delete(key).catch(() => {});
      return null;
    }
    return rec.payload as T;
  } catch {
    return null;
  }
}

export async function setCachedDictLookup<T>(key: string, payload: T): Promise<void> {
  try {
    await db.dictCache.put({ key, cachedAt: Date.now(), payload });
    // Prune very old cache entries lazily if cache grows large
    const count = await db.dictCache.count();
    if (count > 250) {
      const oldest = await db.dictCache.orderBy('cachedAt').limit(count - 200).primaryKeys();
      await db.dictCache.bulkDelete(oldest);
    }
  } catch {
    // Ignore quota errors on cache writes
  }
}

export async function promoteAllInbox(lang?: Lang): Promise<number> {
  const now = Date.now();
  const items = await db.vocab.where('status').equals('inbox').toArray();
  const targets = lang ? items.filter((i) => i.lang === lang) : items;
  if (targets.length === 0) return 0;

  const updatedList: VocabItem[] = targets.map((item) => ({
    ...item,
    status: 'active',
    fsrs: item.fsrs.reps === 0 ? { ...item.fsrs, due: Math.min(item.fsrs.due, now) } : item.fsrs,
    updatedAt: now,
  }));

  await db.transaction('rw', db.vocab, async () => {
    await db.vocab.bulkPut(updatedList);
  });
  emitVocabMutation({ type: 'upsert', items: updatedList });
  return updatedList.length;
}

export interface DeletedVocabSnapshot {
  item: VocabItem;
}

export async function deleteVocabItem(id: string): Promise<void> {
  const now = Date.now();
  let deletedTarget: VocabItem | undefined;
  let affectedPeers: VocabItem[] = [];
  await db.transaction('rw', db.vocab, async () => {
    const target = await db.vocab.get(id);
    if (!target) return;
    deletedTarget = target;
    affectedPeers = await syncBidirectionalLinksInTx(id, target.linkedIds, [], now);
    await db.vocab.delete(id);
  });
  if (deletedTarget) {
    emitVocabMutation({
      type: 'delete',
      entries: [{ lang: deletedTarget.lang, word: deletedTarget.term.trim(), updatedAt: now }],
    });
    if (affectedPeers.length > 0) {
      emitVocabMutation({ type: 'upsert', items: affectedPeers });
    }
  }
}

export async function deleteVocabItemWithSnapshot(id: string): Promise<DeletedVocabSnapshot | null> {
  const now = Date.now();
  let snapshot: DeletedVocabSnapshot | null = null;
  let affectedPeers: VocabItem[] = [];
  await db.transaction('rw', db.vocab, async () => {
    const target = await db.vocab.get(id);
    if (!target) return;
    snapshot = {
      item: {
        ...target,
        contexts: target.contexts.map((c) => ({ ...c })),
        linkedIds: [...target.linkedIds],
        tags: [...target.tags],
        meta: { ...target.meta },
        fsrs: { ...target.fsrs },
      },
    };
    affectedPeers = await syncBidirectionalLinksInTx(id, target.linkedIds, [], now);
    await db.vocab.delete(id);
  });
  if (snapshot) {
    const snap = snapshot as DeletedVocabSnapshot;
    emitVocabMutation({
      type: 'delete',
      entries: [{ lang: snap.item.lang, word: snap.item.term.trim(), updatedAt: now }],
    });
    if (affectedPeers.length > 0) {
      emitVocabMutation({ type: 'upsert', items: affectedPeers });
    }
  }
  return snapshot;
}

export async function restoreDeletedVocabItem(snapshot: DeletedVocabSnapshot): Promise<void> {
  const now = Date.now();
  let restoredItem: VocabItem | null = null;
  let affectedPeers: VocabItem[] = [];
  await db.transaction('rw', db.vocab, async () => {
    // Only re-link peers that still exist in the vault
    const validLinkedIds: string[] = [];
    for (const lid of snapshot.item.linkedIds) {
      if (lid === snapshot.item.id) continue;
      const peer = await db.vocab.get(lid);
      if (peer) validLinkedIds.push(lid);
    }

    restoredItem = {
      ...snapshot.item,
      linkedIds: validLinkedIds,
      updatedAt: now,
    };

    await db.vocab.put(restoredItem);
    if (validLinkedIds.length > 0) {
      affectedPeers = await syncBidirectionalLinksInTx(restoredItem.id, [], validLinkedIds, now);
    }
  });
  if (restoredItem) {
    emitVocabMutation({ type: 'upsert', items: [restoredItem, ...affectedPeers] });
  }
}

export interface ReviewUndoSnapshot {
  vocabId: string;
  previousFsrs: VocabItem['fsrs'];
  previousUpdatedAt: number;
  logId: number;
}

export async function commitReview(
  item: VocabItem,
  rating: FsrsRating,
  nextFsrs: VocabItem['fsrs'],
  nowMs: number = Date.now(),
): Promise<ReviewUndoSnapshot> {
  let logId = 0;
  const updatedItem: VocabItem = {
    ...item,
    fsrs: nextFsrs,
    updatedAt: nowMs,
  };
  await db.transaction('rw', db.vocab, db.reviewLogs, async () => {
    await db.vocab.put(updatedItem);
    logId = await db.reviewLogs.add({
      vocabId: item.id,
      lang: item.lang,
      rating,
      reviewedAt: nowMs,
      dayKey: getLocalDayKey(nowMs),
    });
  });

  emitVocabMutation({ type: 'upsert', items: [updatedItem] });
  return {
    vocabId: item.id,
    previousFsrs: { ...item.fsrs },
    previousUpdatedAt: item.updatedAt,
    logId,
  };
}

export async function undoLastReview(snapshot: ReviewUndoSnapshot): Promise<void> {
  const now = Date.now();
  let restored: VocabItem | undefined;
  await db.transaction('rw', db.vocab, db.reviewLogs, async () => {
    const cur = await db.vocab.get(snapshot.vocabId);
    if (cur) {
      restored = {
        ...cur,
        fsrs: snapshot.previousFsrs,
        // Use strictly advancing timestamp so cloud LWW accepts the undo immediately
        updatedAt: Math.max(now, cur.updatedAt + 1),
      };
      await db.vocab.put(restored);
    }
    if (snapshot.logId) {
      await db.reviewLogs.delete(snapshot.logId);
    }
  });
  if (restored) {
    emitVocabMutation({ type: 'upsert', items: [restored] });
  }
}

export interface BackupPayload {
  app: 'TriLex';
  schemaVersion: 1;
  exportedAt: number;
  vocab: VocabItem[];
  reviewLogs: ReviewLogEntry[];
  settings?: AppSettings;
}

export async function exportBackupPayload(): Promise<BackupPayload> {
  const [vocab, reviewLogs, settings] = await Promise.all([
    db.vocab.toArray(),
    db.reviewLogs.toArray(),
    loadSettings(),
  ]);
  return {
    app: 'TriLex',
    schemaVersion: 1,
    exportedAt: Date.now(),
    vocab,
    reviewLogs,
    settings,
  };
}

export async function importBackupPayload(
  raw: unknown,
  mode: 'merge' | 'replace',
): Promise<{ vocabCount: number; logCount: number }> {
  if (!raw || typeof raw !== 'object') {
    throw new Error('备份文件格式无效');
  }
  const data = raw as Partial<BackupPayload>;
  if (!Array.isArray(data.vocab)) {
    throw new Error('备份文件缺少 vocab 词库数组');
  }

  // Basic sanity check on items
  const validVocab = data.vocab.filter(
    (item): item is VocabItem =>
      Boolean(item) &&
      typeof item.id === 'string' &&
      (item.lang === 'ja' || item.lang === 'en' || item.lang === 'ko') &&
      typeof item.term === 'string' &&
      item.fsrs !== undefined,
  );

  const validLogs = Array.isArray(data.reviewLogs)
    ? data.reviewLogs.filter(
        (l): l is ReviewLogEntry =>
          Boolean(l) && typeof l.vocabId === 'string' && typeof l.reviewedAt === 'number',
      )
    : [];

  const now = Date.now();
  const prevItems = mode === 'replace' ? await db.vocab.toArray() : [];

  await db.transaction('rw', db.vocab, db.reviewLogs, db.meta, async () => {
    if (mode === 'replace') {
      await db.vocab.clear();
      await db.reviewLogs.clear();
    }
    if (validVocab.length > 0) {
      await db.vocab.bulkPut(validVocab);
    }
    if (validLogs.length > 0) {
      const logsWithoutId = validLogs.map(({ id: _ignored, ...rest }) => rest);
      if (mode === 'replace') {
        await db.reviewLogs.bulkAdd(logsWithoutId);
      } else {
        const existingKeys = new Set(
          (await db.reviewLogs.toArray()).map((l) => `${l.vocabId}-${l.reviewedAt}`),
        );
        const fresh = logsWithoutId.filter((l) => !existingKeys.has(`${l.vocabId}-${l.reviewedAt}`));
        if (fresh.length > 0) {
          await db.reviewLogs.bulkAdd(fresh);
        }
      }
    }
    await db.meta.put({ key: 'seeded_v1', value: true });
  });

  if (mode === 'replace') {
    const nextKeys = new Set(validVocab.map((i) => `${i.lang}::${normalizeTerm(i.term, i.lang)}`));
    const removed = prevItems
      .filter((i) => !nextKeys.has(`${i.lang}::${normalizeTerm(i.term, i.lang)}`))
      .map((i) => ({ lang: i.lang, word: i.term.trim(), updatedAt: now }));
    emitVocabMutation({ type: 'replaceAll', items: validVocab, removed });
  } else if (validVocab.length > 0) {
    emitVocabMutation({ type: 'upsert', items: validVocab });
  }

  return { vocabCount: validVocab.length, logCount: validLogs.length };
}
