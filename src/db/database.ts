import Dexie from 'dexie';
import type { Table } from 'dexie';
import { createInitialFsrs } from '../services/fsrsService';
import {
  createEmptyMeta,
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type ContextEntry,
  type ExcerptItem,
  type ExcerptWordLink,
  type FsrsRating,
  type GrammarNote,
  type JaMeta,
  type KoMeta,
  type Lang,
  type PosTag,
  type ReviewLogEntry,
  type VocabItem,
  type WordStatus,
} from '../types/vocab';
import { getLocalDayKey, normalizeTerm } from '../utils/langUtils';
import {
  inferPosForVocabItem,
  isOnlyFallbackOtherPos,
  normalizePosList,
} from '../utils/posUtils';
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

export interface ExcerptWordRef {
  localWordId: string;
  lang: Lang;
  term: string;
  cloudId?: string;
}

export interface ExcerptSyncQueueRecord {
  key: string; // `${userId}::excerpt::${excerptId}`
  userId: string;
  op: 'upsert' | 'delete';
  excerptId: string;
  excerpt?: ExcerptItem;
  wordRefs?: ExcerptWordRef[];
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

export type ExcerptMutationEvent =
  | { type: 'upsert'; entries: Array<{ excerpt: ExcerptItem; wordRefs: ExcerptWordRef[] }> }
  | { type: 'delete'; entries: Array<{ excerptId: string; updatedAt: number }> }
  | {
      type: 'replaceAll';
      entries: Array<{ excerpt: ExcerptItem; wordRefs: ExcerptWordRef[] }>;
      removed: Array<{ excerptId: string; updatedAt: number }>;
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

type ExcerptMutationListener = (event: ExcerptMutationEvent) => void;
const excerptMutationListeners = new Set<ExcerptMutationListener>();

export function subscribeExcerptMutations(listener: ExcerptMutationListener): () => void {
  excerptMutationListeners.add(listener);
  return () => {
    excerptMutationListeners.delete(listener);
  };
}

function emitExcerptMutation(event: ExcerptMutationEvent): void {
  for (const listener of excerptMutationListeners) {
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
  excerpts!: Table<ExcerptItem, string>;
  excerptWords!: Table<ExcerptWordLink, string>;
  excerptSyncQueue!: Table<ExcerptSyncQueueRecord, string>;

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
    this.version(4).stores({
      vocab: 'id, lang, status, term, encounterCount, createdAt, updatedAt, fsrs.due, *tags, *linkedIds',
      reviewLogs: '++id, vocabId, lang, rating, reviewedAt, dayKey',
      meta: 'key',
      dictCache: 'key, cachedAt',
      syncQueue: 'key, userId, updatedAt',
      excerpts: 'id, lang, createdAt, updatedAt, *tags',
      excerptWords: 'key, excerptId, wordId',
      excerptSyncQueue: 'key, userId, updatedAt',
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

/**
 * Replace local excerpts & excerpt_words cache from cloud pull/merge without re-emitting mutations.
 */
export async function applyCloudExcerptsSnapshotToLocal(
  excerpts: ExcerptItem[],
  links: ExcerptWordLink[],
): Promise<void> {
  await db.transaction('rw', db.excerpts, db.excerptWords, async () => {
    await db.excerpts.clear();
    await db.excerptWords.clear();
    if (excerpts.length > 0) {
      await db.excerpts.bulkPut(excerpts);
    }
    if (links.length > 0) {
      await db.excerptWords.bulkPut(links);
    }
  });
}

/**
 * Silently patch Postgres UUID (`cloudId`) onto local vocab rows after cloud upsert/pull.
 */
export async function patchLocalVocabCloudIds(
  pairs: Array<{ id: string; cloudId: string }>,
): Promise<void> {
  if (pairs.length === 0) return;
  await db.transaction('rw', db.vocab, async () => {
    for (const { id, cloudId } of pairs) {
      const existing = await db.vocab.get(id);
      if (existing && existing.cloudId !== cloudId) {
        await db.vocab.put({ ...existing, cloudId });
      }
    }
  });
}

export function createId(prefix: string = 'w'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function createUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // RFC-4122 v4 fallback
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function makeExcerptWordKey(excerptId: string, wordId: string): string {
  return `${excerptId}::${wordId}`;
}

export async function buildWordRefsForExcerpt(excerptId: string): Promise<ExcerptWordRef[]> {
  const links = await db.excerptWords.where('excerptId').equals(excerptId).toArray();
  return buildWordRefsForIds(links.map((l) => l.wordId));
}

export async function buildWordRefsForIds(wordIds: string[]): Promise<ExcerptWordRef[]> {
  if (wordIds.length === 0) return [];
  const uniqueIds = Array.from(new Set(wordIds));
  const items = await db.vocab.bulkGet(uniqueIds);
  const refs: ExcerptWordRef[] = [];
  for (const item of items) {
    if (!item) continue;
    refs.push({
      localWordId: item.id,
      lang: item.lang,
      term: item.term.trim(),
      cloudId: item.cloudId,
    });
  }
  return refs;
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
  const nextSeedIdSet = new Set(nextSeeds.map((s) => s.id));
  await db.transaction('rw', db.vocab, db.reviewLogs, db.excerptWords, db.meta, async () => {
    await db.vocab.clear();
    await db.reviewLogs.clear();
    await db.vocab.bulkPut(nextSeeds);
    // Prune excerpt links pointing to words that no longer exist, while preserving user's excerpts
    const allLinks = await db.excerptWords.toArray();
    const staleLinkKeys = allLinks.filter((l) => !nextSeedIdSet.has(l.wordId)).map((l) => l.key);
    if (staleLinkKeys.length > 0) {
      await db.excerptWords.bulkDelete(staleLinkKeys);
    }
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
  const [prevItems, prevExcerpts] = await Promise.all([
    db.vocab.toArray(),
    db.excerpts.toArray(),
  ]);
  await db.transaction(
    'rw',
    [db.vocab, db.reviewLogs, db.excerpts, db.excerptWords, db.meta],
    async () => {
      await db.vocab.clear();
      await db.reviewLogs.clear();
      await db.excerpts.clear();
      await db.excerptWords.clear();
      await db.meta.put({ key: 'seeded_v1', value: true });
    },
  );
  emitVocabMutation({
    type: 'replaceAll',
    items: [],
    removed: prevItems.map((i) => ({ lang: i.lang, word: i.term.trim(), updatedAt: now })),
  });
  if (prevExcerpts.length > 0) {
    emitExcerptMutation({
      type: 'replaceAll',
      entries: [],
      removed: prevExcerpts.map((e) => ({ excerptId: e.id, updatedAt: now })),
    });
  }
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
  pos?: PosTag[];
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
    const inputPos = normalizePosList(input.pos);
    const existingPos = normalizePosList(existing.pos);
    const resolvedPos =
      existingPos.length > 0 && !isOnlyFallbackOtherPos(existingPos)
        ? existingPos
        : inputPos.length > 0
          ? inputPos
          : existingPos.length > 0
            ? existingPos
            : inferPosForVocabItem({
                lang: existing.lang,
                term: existing.term,
                meaning: existing.meaning || trimmedMeaning,
                meta: existing.meta,
                tags: mergedTags,
              });

    const updated: VocabItem = {
      ...existing,
      meaning: existing.meaning || trimmedMeaning,
      encounterCount: existing.encounterCount + 1,
      contexts: mergedContexts,
      tags: mergedTags,
      pos: resolvedPos,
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
  const cleanTags = Array.from(new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean)));
  const normalizedInputPos = normalizePosList(input.pos);
  const finalPos =
    normalizedInputPos.length > 0
      ? normalizedInputPos
      : inferPosForVocabItem({
          lang: input.lang,
          term: trimmedTerm,
          meaning: trimmedMeaning,
          meta: input.meta,
          tags: cleanTags,
        });

  const item: VocabItem = {
    id,
    lang: input.lang,
    term: trimmedTerm,
    meaning: trimmedMeaning,
    status: input.status,
    encounterCount: 1,
    contexts: newContext ? [newContext] : [],
    linkedIds: validLinkedIds,
    tags: cleanTags,
    pos: finalPos,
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

    const renamedKey =
      (patch.lang !== undefined && patch.lang !== current.lang) ||
      (patch.term !== undefined &&
        normalizeTerm(current.term, current.lang) !==
          normalizeTerm(patch.term, patch.lang ?? current.lang));

    const updatedItem: VocabItem = {
      ...current,
      ...patch,
      linkedIds: nextLinkedIds,
      updatedAt: now,
      ...(renamedKey ? { cloudId: undefined } : {}),
    };
    if (!updatedItem.needs_completion && 'needs_completion' in updatedItem) {
      delete updatedItem.needs_completion;
    }
    if (!updatedItem.cloudId && 'cloudId' in updatedItem) {
      delete updatedItem.cloudId;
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
      renamedKey,
    };
  });

  if (txResult) {
    const { updatedItem, prevLang, prevTerm, affectedPeers, renamedKey } = txResult;
    if (renamedKey) {
      emitVocabMutation({
        type: 'delete',
        entries: [{ lang: prevLang, word: prevTerm.trim(), updatedAt: now }],
      });
    }
    emitVocabMutation({ type: 'upsert', items: [updatedItem, ...affectedPeers] });
    // If word cloud identity changed, re-emit linked excerpts so cloud excerpt_words re-bind to new word row
    if (renamedKey) {
      const linkedRows = await db.excerptWords.where('wordId').equals(id).toArray();
      if (linkedRows.length > 0) {
        const entries: Array<{ excerpt: ExcerptItem; wordRefs: ExcerptWordRef[] }> = [];
        for (const row of linkedRows) {
          const ex = await db.excerpts.get(row.excerptId);
          if (!ex) continue;
          const wordRefs = await buildWordRefsForExcerpt(ex.id);
          entries.push({ excerpt: ex, wordRefs });
        }
        if (entries.length > 0) {
          emitExcerptMutation({ type: 'upsert', entries });
        }
      }
    }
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
  linkedExcerptIds?: string[];
}

export async function deleteVocabItem(id: string): Promise<void> {
  const now = Date.now();
  let deletedTarget: VocabItem | undefined;
  let affectedPeers: VocabItem[] = [];
  await db.transaction('rw', db.vocab, db.excerptWords, async () => {
    const target = await db.vocab.get(id);
    if (!target) return;
    deletedTarget = target;
    affectedPeers = await syncBidirectionalLinksInTx(id, target.linkedIds, [], now);
    // Only delete associations in excerptWords; never delete the excerpts themselves
    await db.excerptWords.where('wordId').equals(id).delete();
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
  await db.transaction('rw', db.vocab, db.excerptWords, async () => {
    const target = await db.vocab.get(id);
    if (!target) return;
    const linkedExcerpts = await db.excerptWords.where('wordId').equals(id).toArray();
    snapshot = {
      item: {
        ...target,
        contexts: target.contexts.map((c) => ({ ...c })),
        linkedIds: [...target.linkedIds],
        tags: [...target.tags],
        pos: target.pos ? target.pos.map((p) => ({ ...p })) : undefined,
        meta: { ...target.meta },
        fsrs: { ...target.fsrs },
      },
      linkedExcerptIds: linkedExcerpts.map((l) => l.excerptId),
    };
    affectedPeers = await syncBidirectionalLinksInTx(id, target.linkedIds, [], now);
    // Only delete associations in excerptWords; never delete the excerpts themselves
    await db.excerptWords.where('wordId').equals(id).delete();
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
  const restoredExcerptIds: string[] = [];

  await db.transaction('rw', db.vocab, db.excerpts, db.excerptWords, async () => {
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
    // Clear stale cloudId because cloud word delete cascaded; re-upsert will assign a fresh cloud UUID
    delete restoredItem.cloudId;

    await db.vocab.put(restoredItem);
    if (validLinkedIds.length > 0) {
      affectedPeers = await syncBidirectionalLinksInTx(restoredItem.id, [], validLinkedIds, now);
    }

    for (const excerptId of snapshot.linkedExcerptIds ?? []) {
      const ex = await db.excerpts.get(excerptId);
      if (!ex) continue;
      await db.excerptWords.put({
        key: makeExcerptWordKey(excerptId, restoredItem.id),
        excerptId,
        wordId: restoredItem.id,
        createdAt: now,
      });
      restoredExcerptIds.push(excerptId);
    }
  });
  if (restoredItem) {
    emitVocabMutation({ type: 'upsert', items: [restoredItem, ...affectedPeers] });
    if (restoredExcerptIds.length > 0) {
      const entries: Array<{ excerpt: ExcerptItem; wordRefs: ExcerptWordRef[] }> = [];
      for (const exId of restoredExcerptIds) {
        const ex = await db.excerpts.get(exId);
        if (!ex) continue;
        const wordRefs = await buildWordRefsForExcerpt(exId);
        entries.push({ excerpt: ex, wordRefs });
      }
      if (entries.length > 0) {
        emitExcerptMutation({ type: 'upsert', entries });
      }
    }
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

// ================= Excerpt CRUD & Excerpt-Word Associations =================

export interface SaveExcerptInput {
  lang: Lang;
  title?: string;
  originalText: string;
  translation?: string;
  source?: string;
  note?: string;
  tags?: string[];
  grammarNotes?: GrammarNote[];
  pinned?: boolean;
  wordIds?: string[];
}

function normalizeGrammarNotesList(notes?: GrammarNote[]): GrammarNote[] {
  if (!Array.isArray(notes)) return [];
  const result: GrammarNote[] = [];
  for (const n of notes) {
    if (!n || typeof n !== 'object') continue;
    const point = typeof n.point === 'string' ? n.point.trim() : '';
    const explanation = typeof n.explanation === 'string' ? n.explanation.replace(/\r\n/g, '\n').trim() : '';
    if (!point && !explanation) continue;
    result.push({
      id: typeof n.id === 'string' && n.id.trim() ? n.id.trim() : createId('gn'),
      point,
      explanation,
    });
  }
  return result;
}

function normalizeTagsList(tags?: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  return Array.from(
    new Set(tags.map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean)),
  );
}

export async function createExcerpt(input: SaveExcerptInput): Promise<ExcerptItem> {
  const now = Date.now();
  const id = createUuid();
  const cleanOriginal = input.originalText.replace(/\r\n/g, '\n').trim();
  const excerpt: ExcerptItem = {
    id,
    lang: input.lang,
    title: input.title?.trim() || undefined,
    originalText: cleanOriginal,
    translation: input.translation?.replace(/\r\n/g, '\n').trim() || undefined,
    source: input.source?.trim() || undefined,
    note: input.note?.replace(/\r\n/g, '\n').trim() || undefined,
    tags: normalizeTagsList(input.tags),
    grammarNotes: normalizeGrammarNotesList(input.grammarNotes),
    pinned: Boolean(input.pinned),
    createdAt: now,
    updatedAt: now,
  };

  const uniqueWordIds = Array.from(new Set((input.wordIds ?? []).filter(Boolean)));
  const validWordIds: string[] = [];

  await db.transaction('rw', db.excerpts, db.excerptWords, db.vocab, async () => {
    await db.excerpts.add(excerpt);
    for (const wid of uniqueWordIds) {
      const exists = await db.vocab.get(wid);
      if (exists) {
        validWordIds.push(wid);
        await db.excerptWords.put({
          key: makeExcerptWordKey(id, wid),
          excerptId: id,
          wordId: wid,
          createdAt: now,
        });
      }
    }
  });

  const wordRefs = await buildWordRefsForIds(validWordIds);
  emitExcerptMutation({ type: 'upsert', entries: [{ excerpt, wordRefs }] });
  return excerpt;
}

export async function updateExcerpt(
  id: string,
  patch: Partial<Omit<ExcerptItem, 'id' | 'createdAt'>> & { wordIds?: string[] },
): Promise<ExcerptItem | undefined> {
  const now = Date.now();
  let updated: ExcerptItem | undefined;

  await db.transaction('rw', db.excerpts, db.excerptWords, db.vocab, async () => {
    const current = await db.excerpts.get(id);
    if (!current) return;

    const { wordIds, ...fields } = patch;
    updated = {
      ...current,
      ...fields,
      title:
        'title' in fields ? fields.title?.trim() || undefined : current.title,
      originalText:
        'originalText' in fields && typeof fields.originalText === 'string'
          ? fields.originalText.replace(/\r\n/g, '\n').trim()
          : current.originalText,
      translation:
        'translation' in fields
          ? fields.translation?.replace(/\r\n/g, '\n').trim() || undefined
          : current.translation,
      source:
        'source' in fields ? fields.source?.trim() || undefined : current.source,
      note:
        'note' in fields
          ? fields.note?.replace(/\r\n/g, '\n').trim() || undefined
          : current.note,
      tags: 'tags' in fields ? normalizeTagsList(fields.tags) : current.tags,
      grammarNotes:
        'grammarNotes' in fields
          ? normalizeGrammarNotesList(fields.grammarNotes)
          : current.grammarNotes,
      pinned: 'pinned' in fields ? Boolean(fields.pinned) : Boolean(current.pinned),
      updatedAt: Math.max(now, current.updatedAt + 1),
    };

    await db.excerpts.put(updated);

    if (wordIds !== undefined) {
      await db.excerptWords.where('excerptId').equals(id).delete();
      const uniqueWordIds = Array.from(new Set(wordIds.filter(Boolean)));
      for (const wid of uniqueWordIds) {
        const exists = await db.vocab.get(wid);
        if (exists) {
          await db.excerptWords.put({
            key: makeExcerptWordKey(id, wid),
            excerptId: id,
            wordId: wid,
            createdAt: now,
          });
        }
      }
    }
  });

  if (updated) {
    const wordRefs = await buildWordRefsForExcerpt(id);
    emitExcerptMutation({ type: 'upsert', entries: [{ excerpt: updated, wordRefs }] });
  }
  return updated;
}

export async function addGrammarNoteToExcerpt(
  excerptId: string,
  point: string,
  explanation: string,
): Promise<ExcerptItem | undefined> {
  const current = await db.excerpts.get(excerptId);
  if (!current) return undefined;
  const cleanPoint = point.trim();
  const cleanExplanation = explanation.replace(/\r\n/g, '\n').trim();
  if (!cleanPoint && !cleanExplanation) return current;

  const nextNote: GrammarNote = {
    id: createId('gn'),
    point: cleanPoint,
    explanation: cleanExplanation,
  };
  return updateExcerpt(excerptId, {
    grammarNotes: [...current.grammarNotes, nextNote],
  });
}

export async function updateGrammarNoteInExcerpt(
  excerptId: string,
  noteId: string,
  point: string,
  explanation: string,
): Promise<ExcerptItem | undefined> {
  const current = await db.excerpts.get(excerptId);
  if (!current) return undefined;
  const cleanPoint = point.trim();
  const cleanExplanation = explanation.replace(/\r\n/g, '\n').trim();
  if (!cleanPoint && !cleanExplanation) return current;

  const nextNotes = current.grammarNotes.map((n) =>
    n.id === noteId ? { ...n, point: cleanPoint, explanation: cleanExplanation } : n,
  );
  return updateExcerpt(excerptId, { grammarNotes: nextNotes });
}

export async function deleteGrammarNoteFromExcerpt(
  excerptId: string,
  noteId: string,
): Promise<ExcerptItem | undefined> {
  const current = await db.excerpts.get(excerptId);
  if (!current) return undefined;
  const nextNotes = current.grammarNotes.filter((n) => n.id !== noteId);
  return updateExcerpt(excerptId, { grammarNotes: nextNotes });
}

export async function toggleExcerptPin(id: string): Promise<ExcerptItem | undefined> {
  const current = await db.excerpts.get(id);
  if (!current) return undefined;
  return updateExcerpt(id, { pinned: !current.pinned });
}

/**
 * Safely backfill missing `pos` on existing vocabulary items.
 * Strictly ONLY populates `pos` when absent/empty, never altering FSRS progress,
 * review schedule, contexts, status, meaning, source, tags, or metadata.
 */
export async function backfillExistingVocabPos(): Promise<{
  scanned: number;
  updated: number;
  updatedItems: VocabItem[];
}> {
  const all = await db.vocab.toArray();
  const now = Date.now();
  const toUpdate: VocabItem[] = [];

  for (const item of all) {
    const existingPos = normalizePosList(item.pos);
    if (existingPos.length > 0) continue;
    const inferred = inferPosForVocabItem(item);
    toUpdate.push({
      ...item,
      pos: inferred,
      updatedAt: Math.max(now, item.updatedAt + 1),
    });
  }

  if (toUpdate.length > 0) {
    await db.transaction('rw', db.vocab, async () => {
      await db.vocab.bulkPut(toUpdate);
    });
    emitVocabMutation({ type: 'upsert', items: toUpdate });
  }

  return { scanned: all.length, updated: toUpdate.length, updatedItems: toUpdate };
}

export interface DeletedExcerptSnapshot {
  excerpt: ExcerptItem;
  wordIds: string[];
}

export async function deleteExcerptWithSnapshot(
  id: string,
): Promise<DeletedExcerptSnapshot | null> {
  const now = Date.now();
  let snapshot: DeletedExcerptSnapshot | null = null;
  await db.transaction('rw', db.excerpts, db.excerptWords, async () => {
    const target = await db.excerpts.get(id);
    if (!target) return;
    const links = await db.excerptWords.where('excerptId').equals(id).toArray();
    snapshot = {
      excerpt: {
        ...target,
        tags: [...target.tags],
        grammarNotes: target.grammarNotes.map((g) => ({ ...g })),
      },
      wordIds: links.map((l) => l.wordId),
    };
    // Only delete excerpt & its link rows; never touch db.vocab
    await db.excerptWords.where('excerptId').equals(id).delete();
    await db.excerpts.delete(id);
  });
  if (snapshot) {
    emitExcerptMutation({
      type: 'delete',
      entries: [{ excerptId: id, updatedAt: now }],
    });
  }
  return snapshot;
}

export async function restoreDeletedExcerpt(snapshot: DeletedExcerptSnapshot): Promise<void> {
  const now = Date.now();
  const restored: ExcerptItem = {
    ...snapshot.excerpt,
    updatedAt: Math.max(now, snapshot.excerpt.updatedAt + 1),
  };
  const validWordIds: string[] = [];

  await db.transaction('rw', db.excerpts, db.excerptWords, db.vocab, async () => {
    await db.excerpts.put(restored);
    for (const wid of snapshot.wordIds) {
      const exists = await db.vocab.get(wid);
      if (exists) {
        validWordIds.push(wid);
        await db.excerptWords.put({
          key: makeExcerptWordKey(restored.id, wid),
          excerptId: restored.id,
          wordId: wid,
          createdAt: now,
        });
      }
    }
  });

  const wordRefs = await buildWordRefsForIds(validWordIds);
  emitExcerptMutation({ type: 'upsert', entries: [{ excerpt: restored, wordRefs }] });
}

/**
 * Find an existing word in vault without mutating its FSRS/status/meaning,
 * or insert a brand new word into the active library (marked `needs_completion: true` when not yet enriched).
 */
export async function findOrCreateWordForExcerpt(input: {
  lang: Lang;
  term: string;
  meaning?: string;
  meta?: VocabItem['meta'];
  pos?: PosTag[];
  context?: { sentence: string; translation?: string; source?: string };
  tags?: string[];
  needsCompletion?: boolean;
}): Promise<{ item: VocabItem; existed: boolean }> {
  const cleanTerm = input.term.trim();
  const existing = await findDuplicateInLang(input.lang, cleanTerm);
  if (existing) {
    return { item: existing, existed: true };
  }

  const now = Date.now();
  const id = createId('w');
  const trimmedSentence = input.context?.sentence?.trim();
  const cleanTags = normalizeTagsList(input.tags);
  const resolvedMeta = input.meta ?? createEmptyMeta(input.lang);
  const resolvedMeaning = input.meaning?.trim() ?? '';
  const inputPos = normalizePosList(input.pos);
  const finalPos =
    inputPos.length > 0
      ? inputPos
      : inferPosForVocabItem({
          lang: input.lang,
          term: cleanTerm,
          meaning: resolvedMeaning,
          meta: resolvedMeta,
          tags: cleanTags,
        });

  const newItem: VocabItem = {
    id,
    lang: input.lang,
    term: cleanTerm,
    meaning: resolvedMeaning,
    status: 'active',
    encounterCount: 1,
    contexts: trimmedSentence
      ? [
          {
            id: createId('ctx'),
            sentence: trimmedSentence,
            translation: input.context?.translation?.trim() || undefined,
            source: input.context?.source?.trim() || undefined,
            addedAt: now,
          },
        ]
      : [],
    linkedIds: [],
    tags: cleanTags,
    pos: finalPos,
    meta: resolvedMeta,
    fsrs: createInitialFsrs(now),
    createdAt: now,
    updatedAt: now,
    ...(input.needsCompletion !== false ? { needs_completion: true } : {}),
  };

  await db.vocab.add(newItem);
  emitVocabMutation({ type: 'upsert', items: [newItem] });
  return { item: newItem, existed: false };
}

export interface BackupExcerptWordRecord {
  excerptId: string;
  wordId: string;
  createdAt?: number;
}

export interface BackupPayload {
  app: 'TriLex';
  schemaVersion: 1 | 2;
  exportedAt: number;
  vocab: VocabItem[];
  reviewLogs: ReviewLogEntry[];
  excerpts?: ExcerptItem[];
  excerptWords?: BackupExcerptWordRecord[];
  settings?: AppSettings;
}

export async function exportBackupPayload(): Promise<BackupPayload> {
  const [rawVocab, reviewLogs, excerpts, rawLinks, settings] = await Promise.all([
    db.vocab.toArray(),
    db.reviewLogs.toArray(),
    db.excerpts.toArray(),
    db.excerptWords.toArray(),
    loadSettings(),
  ]);
  const vocab = rawVocab.map((item) => {
    const cleaned = { ...item };
    if ('cloudId' in cleaned) {
      delete cleaned.cloudId;
    }
    const normPos = normalizePosList(cleaned.pos);
    cleaned.pos = normPos.length > 0 ? normPos : inferPosForVocabItem(cleaned);
    return cleaned;
  });
  const normalizedExcerpts: ExcerptItem[] = excerpts.map((ex) => ({
    ...ex,
    pinned: Boolean(ex.pinned),
  }));
  const excerptWords: BackupExcerptWordRecord[] = rawLinks.map((l) => ({
    excerptId: l.excerptId,
    wordId: l.wordId,
    createdAt: l.createdAt,
  }));
  return {
    app: 'TriLex',
    schemaVersion: 2,
    exportedAt: Date.now(),
    vocab,
    reviewLogs,
    excerpts: normalizedExcerpts,
    excerptWords,
    settings,
  };
}

function normalizeImportedExcerpt(
  raw: unknown,
  fallbackNow: number,
): { excerpt: ExcerptItem; originalRawId: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawLang = obj.lang ?? obj.language;
  if (rawLang !== 'ja' && rawLang !== 'en' && rawLang !== 'ko') return null;

  const rawOriginal =
    typeof obj.originalText === 'string'
      ? obj.originalText
      : typeof obj.original_text === 'string'
        ? obj.original_text
        : '';
  const cleanOriginal = rawOriginal.replace(/\r\n/g, '\n').trim();
  if (!cleanOriginal) return null;

  const rawId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
  const normalizedId = rawId && isUuid(rawId) ? rawId : createUuid();

  const rawCreated =
    typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt)
      ? obj.createdAt
      : typeof obj.created_at === 'string' && Number.isFinite(Date.parse(obj.created_at))
        ? Date.parse(obj.created_at)
        : fallbackNow;
  const rawUpdated =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
      ? obj.updatedAt
      : typeof obj.updated_at === 'string' && Number.isFinite(Date.parse(obj.updated_at))
        ? Date.parse(obj.updated_at)
        : rawCreated;

  const rawGrammar = Array.isArray(obj.grammarNotes)
    ? obj.grammarNotes
    : Array.isArray(obj.grammar_notes)
      ? obj.grammar_notes
      : [];

  return {
    originalRawId: rawId || normalizedId,
    excerpt: {
      id: normalizedId,
      lang: rawLang,
      title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined,
      originalText: cleanOriginal,
      translation:
        typeof obj.translation === 'string' && obj.translation.trim()
          ? obj.translation.replace(/\r\n/g, '\n').trim()
          : undefined,
      source: typeof obj.source === 'string' && obj.source.trim() ? obj.source.trim() : undefined,
      note:
        typeof obj.note === 'string' && obj.note.trim()
          ? obj.note.replace(/\r\n/g, '\n').trim()
          : undefined,
      tags: normalizeTagsList(Array.isArray(obj.tags) ? (obj.tags as string[]) : []),
      grammarNotes: normalizeGrammarNotesList(rawGrammar as GrammarNote[]),
      pinned: Boolean(obj.pinned),
      createdAt: rawCreated,
      updatedAt: rawUpdated,
    },
  };
}

export async function importBackupPayload(
  raw: unknown,
  mode: 'merge' | 'replace',
): Promise<{ vocabCount: number; logCount: number; excerptCount: number }> {
  if (!raw || typeof raw !== 'object') {
    throw new Error('备份文件格式无效');
  }
  const data = raw as Partial<BackupPayload>;
  if (!Array.isArray(data.vocab)) {
    throw new Error('备份文件缺少 vocab 词库数组');
  }

  // Basic sanity check on items + normalize/infer POS for legacy backups without modifying FSRS
  const validVocab = data.vocab
    .filter(
      (item): item is VocabItem =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        (item.lang === 'ja' || item.lang === 'en' || item.lang === 'ko') &&
        typeof item.term === 'string' &&
        item.fsrs !== undefined,
    )
    .map((item) => {
      const normPos = normalizePosList(item.pos);
      return {
        ...item,
        pos: normPos.length > 0 ? normPos : inferPosForVocabItem(item),
      };
    });

  const validLogs = Array.isArray(data.reviewLogs)
    ? data.reviewLogs.filter(
        (l): l is ReviewLogEntry =>
          Boolean(l) && typeof l.vocabId === 'string' && typeof l.reviewedAt === 'number',
      )
    : [];

  const now = Date.now();
  const hasExcerptsField = Array.isArray(data.excerpts);
  const excerptIdRemap = new Map<string, string>();
  const validExcerpts: ExcerptItem[] = [];
  if (hasExcerptsField) {
    for (const rawEx of data.excerpts!) {
      const normalized = normalizeImportedExcerpt(rawEx, now);
      if (!normalized) continue;
      excerptIdRemap.set(normalized.originalRawId, normalized.excerpt.id);
      validExcerpts.push(normalized.excerpt);
    }
  }

  const rawLinksInput = Array.isArray(data.excerptWords) ? (data.excerptWords as unknown[]) : [];
  const parsedLinks: Array<{ excerptId: string; wordId: string; createdAt: number }> = [];
  for (const rawLink of rawLinksInput) {
    if (!rawLink || typeof rawLink !== 'object') continue;
    const obj = rawLink as Record<string, unknown>;
    const rawExId =
      typeof obj.excerptId === 'string'
        ? obj.excerptId.trim()
        : typeof obj.excerpt_id === 'string'
          ? obj.excerpt_id.trim()
          : '';
    const rawWordId =
      typeof obj.wordId === 'string'
        ? obj.wordId.trim()
        : typeof obj.word_id === 'string'
          ? obj.word_id.trim()
          : '';
    if (!rawExId || !rawWordId) continue;
    const mappedExId = excerptIdRemap.get(rawExId) ?? rawExId;
    const createdAt =
      typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? obj.createdAt : now;
    parsedLinks.push({ excerptId: mappedExId, wordId: rawWordId, createdAt });
  }

  const prevItems = mode === 'replace' ? await db.vocab.toArray() : [];
  const prevExcerpts = mode === 'replace' && hasExcerptsField ? await db.excerpts.toArray() : [];
  const upsertedExcerptIds: string[] = [];

  await db.transaction(
    'rw',
    [db.vocab, db.reviewLogs, db.excerpts, db.excerptWords, db.meta],
    async () => {
      if (mode === 'replace') {
        await db.vocab.clear();
        await db.reviewLogs.clear();
        if (hasExcerptsField) {
          await db.excerpts.clear();
          await db.excerptWords.clear();
        }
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
          const fresh = logsWithoutId.filter(
            (l) => !existingKeys.has(`${l.vocabId}-${l.reviewedAt}`),
          );
          if (fresh.length > 0) {
            await db.reviewLogs.bulkAdd(fresh);
          }
        }
      }

      if (hasExcerptsField) {
        if (mode === 'replace') {
          if (validExcerpts.length > 0) {
            await db.excerpts.bulkPut(validExcerpts);
            for (const ex of validExcerpts) upsertedExcerptIds.push(ex.id);
          }
        } else {
          for (const incoming of validExcerpts) {
            const existing = await db.excerpts.get(incoming.id);
            if (!existing || incoming.updatedAt >= existing.updatedAt) {
              await db.excerpts.put(incoming);
              upsertedExcerptIds.push(incoming.id);
            }
          }
        }

        if (parsedLinks.length > 0) {
          const currentWordIds = new Set((await db.vocab.toArray()).map((v) => v.id));
          const currentExcerptIds = new Set((await db.excerpts.toArray()).map((e) => e.id));
          const linksToPut: ExcerptWordLink[] = [];
          for (const link of parsedLinks) {
            if (!currentExcerptIds.has(link.excerptId) || !currentWordIds.has(link.wordId)) {
              continue;
            }
            linksToPut.push({
              key: makeExcerptWordKey(link.excerptId, link.wordId),
              excerptId: link.excerptId,
              wordId: link.wordId,
              createdAt: link.createdAt,
            });
            if (!upsertedExcerptIds.includes(link.excerptId)) {
              upsertedExcerptIds.push(link.excerptId);
            }
          }
          if (linksToPut.length > 0) {
            await db.excerptWords.bulkPut(linksToPut);
          }
        }
      } else if (mode === 'replace') {
        // Legacy backup without excerpts: preserve existing excerpts but prune links to removed vocab
        const currentWordIds = new Set((await db.vocab.toArray()).map((v) => v.id));
        const existingLinks = await db.excerptWords.toArray();
        const dangling = existingLinks
          .filter((l) => !currentWordIds.has(l.wordId))
          .map((l) => l.key);
        if (dangling.length > 0) {
          await db.excerptWords.bulkDelete(dangling);
        }
      }

      await db.meta.put({ key: 'seeded_v1', value: true });
    },
  );

  if (mode === 'replace') {
    const nextKeys = new Set(validVocab.map((i) => `${i.lang}::${normalizeTerm(i.term, i.lang)}`));
    const removed = prevItems
      .filter((i) => !nextKeys.has(`${i.lang}::${normalizeTerm(i.term, i.lang)}`))
      .map((i) => ({ lang: i.lang, word: i.term.trim(), updatedAt: now }));
    emitVocabMutation({ type: 'replaceAll', items: validVocab, removed });
  } else if (validVocab.length > 0) {
    emitVocabMutation({ type: 'upsert', items: validVocab });
  }

  if (hasExcerptsField) {
    const uniqueUpsertedIds = Array.from(new Set(upsertedExcerptIds));
    const entries: Array<{ excerpt: ExcerptItem; wordRefs: ExcerptWordRef[] }> = [];
    for (const exId of uniqueUpsertedIds) {
      const ex = await db.excerpts.get(exId);
      if (!ex) continue;
      const wordRefs = await buildWordRefsForExcerpt(exId);
      entries.push({ excerpt: ex, wordRefs });
    }
    if (mode === 'replace') {
      const nextExIds = new Set(validExcerpts.map((e) => e.id));
      const removedEx = prevExcerpts
        .filter((e) => !nextExIds.has(e.id))
        .map((e) => ({ excerptId: e.id, updatedAt: now }));
      emitExcerptMutation({ type: 'replaceAll', entries, removed: removedEx });
    } else if (entries.length > 0) {
      emitExcerptMutation({ type: 'upsert', entries });
    }
  }

  return {
    vocabCount: validVocab.length,
    logCount: validLogs.length,
    excerptCount: validExcerpts.length,
  };
}
