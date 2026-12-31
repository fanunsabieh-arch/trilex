import { useLiveQuery } from 'dexie-react-hooks';
import {
  BookOpen,
  Cloud,
  CloudOff,
  Inbox,
  Layers,
  Loader2,
  Moon,
  Plus,
  ScrollText,
  Search,
  Settings,
  Share,
  Sun,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QuickCaptureSheet } from './components/capture/QuickCaptureSheet';
import { ExcerptDetailSheet } from './components/excerpts/ExcerptDetailSheet';
import { ExcerptEditorSheet } from './components/excerpts/ExcerptEditorSheet';
import { ExcerptsView } from './components/excerpts/ExcerptsView';
import { InboxView } from './components/inbox/InboxView';
import { LibraryView } from './components/library/LibraryView';
import { WordDetailSheet } from './components/library/WordDetailSheet';
import { ReviewView } from './components/review/ReviewView';
import { OmniSearchCenter } from './components/search/OmniSearchCenter';
import { ToastBanner, type ToastAction, type ToastMessage } from './components/shared/ToastBanner';
import type { CloudSyncState } from './components/stats/CloudSyncCard';
import { StatsSettingsView } from './components/stats/StatsSettingsView';
import { getSupabaseClient } from './config/supabaseConfig';
import {
  backfillExistingVocabPos,
  db,
  deleteExcerptWithSnapshot,
  deleteVocabItemWithSnapshot,
  ensureInitialized,
  getMetaValue,
  loadSettings,
  restoreDeletedExcerpt,
  restoreDeletedVocabItem,
  saveSettings,
  subscribeExcerptMutations,
  subscribeVocabMutations,
  toggleExcerptPin,
  type CaptureWordInput,
} from './db/database';
import { isCardDue } from './services/fsrsService';
import {
  backfillFallbackPosWithDictionary,
  completePendingMuseWords,
  createApiToken,
  listApiTokens,
  revokeApiToken,
} from './services/museApi';
import {
  enqueueExcerptMutationForUser,
  enqueueMutationForUser,
  flushPendingSyncQueue,
  getLastCloudSyncAt,
  migrateAndMergeOnLogin,
  prepareSignOut,
  pullLatestFromCloud,
} from './services/supabaseSync';
import { initSpeechVoices } from './services/ttsService';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type ExcerptItem,
  type ExcerptWordLink,
  type Lang,
  type VocabItem,
} from './types/vocab';
import {
  detectInputScript,
  detectLanguage,
  getLocalDayKey,
  isIosSafariNonStandalone,
  LANG_CONFIG,
  looksClearlyChinese,
} from './utils/langUtils';
import { getExcerptDisplayTitle } from './utils/excerptUtils';

type MainTabId = 'review' | 'inbox' | 'library' | 'excerpts';
type TabId = MainTabId | 'stats';
type DetailOverlayEntry = { kind: 'word'; id: string } | { kind: 'excerpt'; id: string };

export default function App() {
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>('review');
  const lastMainTabRef = useRef<MainTabId>('review');
  const [activeLang, setActiveLang] = useState<Lang>('ja');
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);

  // Omni-Search state (unified lookup + local vault search)
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchLang, setSearchLang] = useState<Lang>('ja');
  const [searchAutoLang, setSearchAutoLang] = useState<Lang | null>(null);
  const [isSearchComposing, setIsSearchComposing] = useState(false);
  const [searchSubmitCounter, setSearchSubmitCounter] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  // Refs avoid stale closures across rapid iOS/desktop IME compositionstart -> input -> compositionend events
  const preferredSearchLangRef = useRef<Lang>('ja');
  const searchAutoLangRef = useRef<Lang | null>(null);
  const searchManualLockRef = useRef(false);
  const isComposingRef = useRef(false);

  // Manual Capture / Edit Sheet states
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureInitialLang, setCaptureInitialLang] = useState<Lang>('ja');
  const [capturePrefill, setCapturePrefill] = useState<Partial<CaptureWordInput> | null>(null);
  const [editingItem, setEditingItem] = useState<VocabItem | null>(null);

  // Excerpt Editor Sheet states
  const [excerptEditorOpen, setExcerptEditorOpen] = useState(false);
  const [excerptInitialLang, setExcerptInitialLang] = useState<Lang>('ja');
  const [editingExcerpt, setEditingExcerpt] = useState<ExcerptItem | null>(null);

  const [nowTick, setNowTick] = useState(() => Date.now());

  // Keep header height synced to CSS variable so OmniSearchCenter docks pixel-flush under safe-top header
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const sync = () => {
      document.documentElement.style.setProperty(
        '--omni-header-height',
        `${Math.round(el.getBoundingClientRect().height)}px`,
      );
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    window.addEventListener('resize', sync);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', sync);
    };
  }, []);

  // Periodic tick to keep FSRS learning steps & relative due times fresh without impure Date.now() in render
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const bumpNowTick = useCallback(() => setNowTick(Date.now()), []);

  // Unified detail overlay stack (supports Word <-> Cognate <-> Excerpt hopping with Back support)
  const [detailStack, setDetailStack] = useState<DetailOverlayEntry[]>([]);

  // Toast notification
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback(
    (
      text: string,
      tone: ToastMessage['tone'] = 'info',
      options?: { durationMs?: number; action?: ToastAction },
    ) => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
      const durationMs = options?.durationMs ?? (options?.action ? 5000 : 3400);
      setToast({ id: Date.now(), text, tone, action: options?.action });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
      }, durationMs);
    },
    [],
  );

  const handleDeleteVocabWithUndo = useCallback(
    async (item: VocabItem) => {
      const snapshot = await deleteVocabItemWithSnapshot(item.id);
      setDetailStack((prev) => prev.filter((e) => !(e.kind === 'word' && e.id === item.id)));
      bumpNowTick();
      if (!snapshot) return;

      let restored = false;
      notify(`已删除「${snapshot.item.term}」`, 'info', {
        durationMs: 5000,
        action: {
          label: '撤销',
          onClick: () => {
            if (restored) return;
            restored = true;
            void restoreDeletedVocabItem(snapshot).then(() => {
              bumpNowTick();
              notify(`已恢复「${snapshot.item.term}」`, 'success');
            });
          },
        },
      });
    },
    [bumpNowTick, notify],
  );

  const handleDeleteExcerptWithUndo = useCallback(
    async (excerpt: ExcerptItem) => {
      const snapshot = await deleteExcerptWithSnapshot(excerpt.id);
      setDetailStack((prev) => prev.filter((e) => !(e.kind === 'excerpt' && e.id === excerpt.id)));
      bumpNowTick();
      if (!snapshot) return;

      const label = getExcerptDisplayTitle(snapshot.excerpt).text.slice(0, 18);
      let restored = false;
      notify(`已删除摘录「${label}」`, 'info', {
        durationMs: 5000,
        action: {
          label: '撤销',
          onClick: () => {
            if (restored) return;
            restored = true;
            void restoreDeletedExcerpt(snapshot).then(() => {
              bumpNowTick();
              notify(`已恢复摘录「${label}」`, 'success');
            });
          },
        },
      });
    },
    [bumpNowTick, notify],
  );

  const handleToggleExcerptPin = useCallback(
    async (excerpt: ExcerptItem) => {
      const updated = await toggleExcerptPin(excerpt.id);
      if (!updated) return;
      bumpNowTick();
      notify(updated.pinned ? '已置顶摘录' : '已取消置顶', 'success');
    },
    [bumpNowTick, notify],
  );

  // Initialize DB, seed starter data on first launch, backfill missing POS, load settings, warm TTS voices
  useEffect(() => {
    let active = true;
    const cleanupVoices = initSpeechVoices();

    (async () => {
      await ensureInitialized();
      await backfillExistingVocabPos();
      const loaded = await loadSettings();
      if (!active) return;
      setSettings(loaded);
      setReady(true);
      void backfillFallbackPosWithDictionary(loaded);
    })();

    return () => {
      active = false;
      cleanupVoices();
    };
  }, []);

  // Apply dark/light class & iOS status-bar theme-color meta tag
  useEffect(() => {
    const html = document.documentElement;
    html.classList.remove('dark', 'light');
    html.classList.add(settings.theme);

    const meta = document.getElementById('meta-theme-color');
    if (meta) {
      meta.setAttribute('content', settings.theme === 'dark' ? '#14161C' : '#F6F7F9');
    }
  }, [settings.theme]);

  const handleUpdateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    await saveSettings(patch);
  }, []);

  // Live reactive IndexedDB queries
  const allItems = useLiveQuery(() => db.vocab.toArray(), [], [] as VocabItem[]);
  const allExcerpts = useLiveQuery(() => db.excerpts.toArray(), [], [] as ExcerptItem[]);
  const allExcerptWords = useLiveQuery(
    () => db.excerptWords.toArray(),
    [],
    [] as ExcerptWordLink[],
  );
  const reviewLogs = useLiveQuery(() => db.reviewLogs.toArray(), [], []);

  // ================= Supabase Cloud Sync State & Lifecycle =================
  const {
    client: supabaseClient,
    config: supabaseConfig,
    keyRejected: supabaseKeyRejected,
  } = useMemo(
    () => getSupabaseClient(settings),
    [settings],
  );

  const [cloudUser, setCloudUser] = useState<{ id: string; email: string } | null>(null);
  const [cloudStatus, setCloudStatus] = useState<CloudSyncState['status']>('local');
  const [cloudLastSyncAt, setCloudLastSyncAt] = useState<number | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);

  const cloudUserId = cloudUser?.id ?? null;
  const pendingSyncCount = useLiveQuery(
    async () => {
      if (!cloudUserId) return 0;
      const [wCount, eCount] = await Promise.all([
        db.syncQueue.where('userId').equals(cloudUserId).count(),
        db.excerptSyncQueue.where('userId').equals(cloudUserId).count(),
      ]);
      return wCount + eCount;
    },
    [cloudUserId],
    0,
  );

  const syncInFlightRef = useRef(false);
  const bootstrappedUserRef = useRef<string | null>(null);
  const lastPullTsRef = useRef(0);
  const settingsRef = useRef<AppSettings>(settings);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const triggerMuseAutoCompletion = useCallback(() => {
    void (async () => {
      const backfillRes = await backfillExistingVocabPos();
      if (backfillRes.updated > 0) {
        bumpNowTick();
      }
      const res = await completePendingMuseWords(settingsRef.current);
      if (res.completed > 0) {
        bumpNowTick();
        notify(`已自动补全 ${res.completed} 个外部新词的词典字段`, 'info');
      }
      const dictPosRes = await backfillFallbackPosWithDictionary(settingsRef.current);
      if (dictPosRes.enriched > 0) {
        bumpNowTick();
      }
    })();
  }, [bumpNowTick, notify]);

  const bootstrapUserSync = useCallback(
    async (userId: string, showMigrationToast: boolean) => {
      if (!supabaseClient) return;
      if (syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      setCloudStatus('syncing');
      setCloudError(null);
      try {
        const currentOwner = await getMetaValue<string>('cloud_session_owner');
        if (currentOwner !== userId) {
          const summary = await migrateAndMergeOnLogin(supabaseClient, userId);
          setCloudLastSyncAt(Date.now());
          setCloudStatus('synced');
          bumpNowTick();
          if (showMigrationToast) {
            const parts: string[] = [];
            if (summary.uploaded > 0) parts.push(`上传 ${summary.uploaded} 词`);
            if (summary.downloaded > 0) parts.push(`拉取 ${summary.downloaded} 词`);
            if ((summary.uploadedExcerpts ?? 0) > 0) {
              parts.push(`上传 ${summary.uploadedExcerpts} 摘录`);
            }
            if ((summary.downloadedExcerpts ?? 0) > 0) {
              parts.push(`拉取 ${summary.downloadedExcerpts} 摘录`);
            }
            notify(
              parts.length > 0
                ? `云端同步完成：${parts.join('，')}（共 ${summary.total} 词）`
                : `已连接云端词库（共 ${summary.total} 词）`,
              'success',
            );
          }
        } else {
          await pullLatestFromCloud(supabaseClient, userId);
          setCloudLastSyncAt(Date.now());
          setCloudStatus('synced');
          bumpNowTick();
        }
        lastPullTsRef.current = Date.now();
        triggerMuseAutoCompletion();
      } catch (err) {
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        setCloudStatus(offline ? 'offline' : 'error');
        setCloudError(offline ? '当前离线，已切入本地缓存模式' : (err as Error).message || '云端同步失败');
      } finally {
        syncInFlightRef.current = false;
      }
    },
    [supabaseClient, bumpNowTick, notify, triggerMuseAutoCompletion],
  );

  const syncCloudNow = useCallback(
    async (options?: { silent?: boolean; force?: boolean }): Promise<boolean> => {
      if (!supabaseClient || !cloudUserId) return false;
      if (!options?.force && Date.now() - lastPullTsRef.current < 800) {
        return true;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setCloudStatus('offline');
        if (!options?.silent) notify('当前处于离线状态，恢复网络后将自动补同步', 'warning');
        return false;
      }
      if (syncInFlightRef.current) return true;
      syncInFlightRef.current = true;
      setCloudStatus('syncing');
      setCloudError(null);
      try {
        const res = await pullLatestFromCloud(supabaseClient, cloudUserId);
        lastPullTsRef.current = Date.now();
        setCloudLastSyncAt(Date.now());
        setCloudStatus('synced');
        if (res.changed || res.pushed > 0) {
          bumpNowTick();
        }
        if (!options?.silent) {
          notify(
            res.totalExcerpts > 0
              ? `云端同步完成（共 ${res.total} 词 · ${res.totalExcerpts} 条摘录）`
              : `云端同步完成（共 ${res.total} 词）`,
            'success',
          );
        }
        triggerMuseAutoCompletion();
        return true;
      } catch (err) {
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        setCloudStatus(offline ? 'offline' : 'error');
        setCloudError((err as Error).message || '云端同步失败');
        if (!options?.silent) {
          notify(`同步失败：${(err as Error).message}`, 'warning');
        }
        return false;
      } finally {
        syncInFlightRef.current = false;
      }
    },
    [supabaseClient, cloudUserId, bumpNowTick, notify, triggerMuseAutoCompletion],
  );

  // Restore persisted Supabase Auth session & listen to auth changes
  useEffect(() => {
    if (!ready || !supabaseClient) {
      return;
    }
    let active = true;

    void getLastCloudSyncAt().then((ts) => {
      if (active && ts) setCloudLastSyncAt(ts);
    });

    const handleSession = (user: { id: string; email?: string | null } | null, notifyOnMerge: boolean) => {
      if (!active) return;
      if (user) {
        setCloudUser({ id: user.id, email: user.email ?? '' });
        if (bootstrappedUserRef.current !== user.id) {
          bootstrappedUserRef.current = user.id;
          void bootstrapUserSync(user.id, notifyOnMerge);
        }
      } else {
        bootstrappedUserRef.current = null;
        setCloudUser(null);
        setCloudStatus('local');
        setCloudError(null);
      }
    };

    void supabaseClient.auth.getSession().then(({ data }) => {
      handleSession(data.session?.user ?? null, false);
    });

    const { data: authSub } = supabaseClient.auth.onAuthStateChange((event, session) => {
      handleSession(session?.user ?? null, event === 'SIGNED_IN');
    });

    return () => {
      active = false;
      authSub.subscription.unsubscribe();
    };
  }, [ready, supabaseClient, bootstrapUserSync]);

  // Subscribe to all local Dexie vocab & excerpt mutations -> queue & push to Supabase immediately (or hold offline)
  useEffect(() => {
    if (!supabaseClient || !cloudUserId) return;

    const flushAfterEnqueue = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setCloudStatus('offline');
        return;
      }
      try {
        setCloudStatus('syncing');
        const res = await flushPendingSyncQueue(supabaseClient, cloudUserId);
        setCloudLastSyncAt(Date.now());
        setCloudStatus(res.remaining > 0 && !res.excerptsTableMissing ? 'offline' : 'synced');
        setCloudError(null);
      } catch (err) {
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        setCloudStatus(offline ? 'offline' : 'error');
        setCloudError(offline ? '离线缓存中，联网后自动补同步' : (err as Error).message);
      }
    };

    const unsubVocab = subscribeVocabMutations((event) => {
      void (async () => {
        await enqueueMutationForUser(cloudUserId, event);
        await flushAfterEnqueue();
      })();
    });

    const unsubExcerpts = subscribeExcerptMutations((event) => {
      void (async () => {
        await enqueueExcerptMutationForUser(cloudUserId, event);
        await flushAfterEnqueue();
      })();
    });

    return () => {
      unsubVocab();
      unsubExcerpts();
    };
  }, [supabaseClient, cloudUserId]);

  const selectTab = useCallback(
    (nextTab: TabId) => {
      if (nextTab !== 'stats') {
        lastMainTabRef.current = nextTab;
      }
      setDetailStack([]);
      setActiveTab(nextTab);
      if (
        (nextTab === 'review' || nextTab === 'library' || nextTab === 'excerpts') &&
        supabaseClient &&
        cloudUserId
      ) {
        void syncCloudNow({ silent: true, force: true });
      }
    },
    [supabaseClient, cloudUserId, syncCloudNow],
  );

  const openStatsSettings = useCallback((anchorId?: string) => {
    setDetailStack([]);
    setSearchOpen(false);
    setActiveTab('stats');
    if (anchorId) {
      window.setTimeout(() => {
        document.getElementById(anchorId)?.scrollIntoView({ behavior: 'smooth' });
      }, 80);
    }
  }, []);

  const toggleStatsSettings = useCallback(() => {
    if (activeTab === 'stats') {
      selectTab(lastMainTabRef.current);
    } else {
      openStatsSettings();
    }
  }, [activeTab, openStatsSettings, selectTab]);

  // Auto-flush offline queue & pull when network comes back online or app returns to foreground
  useEffect(() => {
    if (!supabaseClient || !cloudUserId) return;
    const onOnline = () => {
      void syncCloudNow({ silent: true, force: true });
    };
    const onOffline = () => {
      setCloudStatus('offline');
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncCloudNow({ silent: true });
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [supabaseClient, cloudUserId, syncCloudNow]);

  const handleCloudSignIn = useCallback(
    async (email: string, password: string) => {
      if (!supabaseClient) throw new Error('请先配置 Supabase URL 和 Anon Key');
      const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message);
      if (data.user) {
        setCloudUser({ id: data.user.id, email: data.user.email ?? email });
        if (bootstrappedUserRef.current !== data.user.id) {
          bootstrappedUserRef.current = data.user.id;
          await bootstrapUserSync(data.user.id, true);
        }
      }
    },
    [supabaseClient, bootstrapUserSync],
  );

  const handleCloudSignUp = useCallback(
    async (email: string, password: string): Promise<{ needsEmailConfirm: boolean }> => {
      if (!supabaseClient) throw new Error('请先配置 Supabase URL 和 Anon Key');
      const { data, error } = await supabaseClient.auth.signUp({ email, password });
      if (error) throw new Error(error.message);
      if (data.session && data.user) {
        setCloudUser({ id: data.user.id, email: data.user.email ?? email });
        if (bootstrappedUserRef.current !== data.user.id) {
          bootstrappedUserRef.current = data.user.id;
          await bootstrapUserSync(data.user.id, true);
        }
        return { needsEmailConfirm: false };
      }
      return { needsEmailConfirm: true };
    },
    [supabaseClient, bootstrapUserSync],
  );

  const handleCloudSignOut = useCallback(async () => {
    if (!supabaseClient) return;
    if (cloudUserId) {
      await prepareSignOut(supabaseClient, cloudUserId);
    }
    await supabaseClient.auth.signOut();
    bootstrappedUserRef.current = null;
    setCloudUser(null);
    setCloudStatus('local');
    setCloudError(null);
    notify('已退出云端账号，已切回本地模式', 'info');
  }, [supabaseClient, cloudUserId, notify]);

  const handleListApiTokens = useCallback(async () => {
    if (!supabaseClient || !cloudUserId) return [];
    return listApiTokens(supabaseClient);
  }, [supabaseClient, cloudUserId]);

  const handleCreateApiToken = useCallback(
    async (label: string) => {
      if (!supabaseClient || !cloudUserId) {
        throw new Error('请先登录后再生成 API 令牌');
      }
      return createApiToken(supabaseClient, label);
    },
    [supabaseClient, cloudUserId],
  );

  const handleRevokeApiToken = useCallback(
    async (tokenId: string) => {
      if (!supabaseClient || !cloudUserId) {
        throw new Error('请先登录');
      }
      return revokeApiToken(supabaseClient, tokenId);
    },
    [supabaseClient, cloudUserId],
  );

  const cloudSyncState: CloudSyncState = useMemo(
    () => ({
      configured: Boolean(supabaseConfig.url && supabaseConfig.anonKey),
      configSource: supabaseConfig.source,
      keyRejected: supabaseKeyRejected,
      user: supabaseClient ? cloudUser : null,
      status: supabaseClient && cloudUser ? cloudStatus : 'local',
      pendingCount: pendingSyncCount,
      lastSyncAt: cloudLastSyncAt,
      errorMessage: cloudError,
    }),
    [
      supabaseConfig.url,
      supabaseConfig.anonKey,
      supabaseConfig.source,
      supabaseKeyRejected,
      supabaseClient,
      cloudUser,
      cloudStatus,
      pendingSyncCount,
      cloudLastSyncAt,
      cloudError,
    ],
  );

  const currentOverlay = detailStack[detailStack.length - 1] ?? null;
  const currentDetailItem = useMemo(
    () =>
      currentOverlay?.kind === 'word'
        ? allItems.find((i) => i.id === currentOverlay.id) ?? null
        : null,
    [allItems, currentOverlay],
  );
  const currentDetailExcerpt = useMemo(
    () =>
      currentOverlay?.kind === 'excerpt'
        ? allExcerpts.find((e) => e.id === currentOverlay.id) ?? null
        : null,
    [allExcerpts, currentOverlay],
  );

  // Linked excerpts for currently viewed WordDetailSheet
  const linkedExcerptsForDetailWord = useMemo(() => {
    if (!currentDetailItem) return [];
    const exById = new Map(allExcerpts.map((e) => [e.id, e]));
    const list: ExcerptItem[] = [];
    const seen = new Set<string>();
    for (const link of allExcerptWords) {
      if (link.wordId !== currentDetailItem.id || seen.has(link.excerptId)) continue;
      const ex = exById.get(link.excerptId);
      if (ex) {
        seen.add(link.excerptId);
        list.push(ex);
      }
    }
    return list.sort((a, b) => {
      const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      if (pinDiff !== 0) return pinDiff;
      return b.createdAt - a.createdAt || b.updatedAt - a.updatedAt;
    });
  }, [currentDetailItem, allExcerptWords, allExcerpts]);

  // Linked words for currently viewed ExcerptDetailSheet
  const linkedWordsForDetailExcerpt = useMemo(() => {
    if (!currentDetailExcerpt) return [];
    const wordById = new Map(allItems.map((i) => [i.id, i]));
    const list: VocabItem[] = [];
    const seen = new Set<string>();
    for (const link of allExcerptWords) {
      if (link.excerptId !== currentDetailExcerpt.id || seen.has(link.wordId)) continue;
      const w = wordById.get(link.wordId);
      if (w) {
        seen.add(link.wordId);
        list.push(w);
      }
    }
    return list;
  }, [currentDetailExcerpt, allExcerptWords, allItems]);

  // Initial linked word IDs when editing an excerpt
  const editingExcerptLinkedWordIds = useMemo(() => {
    if (!editingExcerpt) return [];
    return allExcerptWords
      .filter((l) => l.excerptId === editingExcerpt.id)
      .map((l) => l.wordId);
  }, [editingExcerpt, allExcerptWords]);

  // Backup reminder status (surfaces subtle indicator dot on top-right settings gear)
  const needsBackupReminder = useMemo(() => {
    const MS_PER_DAY = 86_400_000;
    const hasEverBackedUp =
      typeof settings.lastBackupAt === 'number' && settings.lastBackupAt > 0;
    const newWordsSinceBackup = hasEverBackedUp
      ? Math.max(0, allItems.length - (settings.lastBackupVocabCount ?? 0))
      : allItems.length;
    const overdueByDays = hasEverBackedUp && nowTick - settings.lastBackupAt! > 30 * MS_PER_DAY;
    const overdueByNewWords = hasEverBackedUp && newWordsSinceBackup > 20;
    const neverBackedUpTrigger = !hasEverBackedUp && allItems.length >= 10;
    return overdueByDays || overdueByNewWords || neverBackedUpTrigger;
  }, [settings.lastBackupAt, settings.lastBackupVocabCount, allItems.length, nowTick]);

  // Derived badge counters (todayTotalReviewed uses the exact same reviewLogs definition as Stats)
  const { totalDue, inboxCount, todayReviewedByLang, todayTotalReviewed } = useMemo(() => {
    let due = 0;
    let inbox = 0;
    for (const item of allItems) {
      if (item.status === 'inbox') inbox += 1;
      if (isCardDue(item, nowTick)) due += 1;
    }

    const todayKey = getLocalDayKey(nowTick);
    const byLang: Record<Lang, number> = { ja: 0, en: 0, ko: 0 };
    for (const log of reviewLogs) {
      if (log.dayKey === todayKey) {
        byLang[log.lang] += 1;
      }
    }

    return {
      totalDue: due,
      inboxCount: inbox,
      todayReviewedByLang: byLang,
      todayTotalReviewed: byLang.ja + byLang.en + byLang.ko,
    };
  }, [allItems, reviewLogs, nowTick]);

  const focusOmniSearch = useCallback(
    (prefillLang?: Lang) => {
      if (prefillLang) {
        preferredSearchLangRef.current = prefillLang;
        setSearchLang(prefillLang);
        searchManualLockRef.current = false;
        searchAutoLangRef.current = null;
        setSearchAutoLang(null);
      } else if (!searchQuery.trim()) {
        preferredSearchLangRef.current = activeLang;
        setSearchLang(activeLang);
        searchAutoLangRef.current = null;
        setSearchAutoLang(null);
      }
      setSearchOpen(true);
      window.setTimeout(() => searchInputRef.current?.focus(), 20);
    },
    [activeLang, searchQuery],
  );

  const applySearchLangForValue = useCallback((val: string, composing: boolean) => {
    if (!val.trim()) {
      searchManualLockRef.current = false;
      if (searchAutoLangRef.current) {
        setSearchLang(preferredSearchLangRef.current);
        searchAutoLangRef.current = null;
        setSearchAutoLang(null);
      }
      return;
    }

    if (searchManualLockRef.current) return;

    // Only auto-switch on explicit foreign script (Kana / Hangul / Latin).
    // Pure Hanzi preserves the user's chosen target language (JA / EN / KO) for ZH -> Foreign lookup.
    const detected = detectLanguage(val, { defaultKanjiToJa: false });

    // During Pinyin / Romaji IME composition, temporary Latin letters (e.g. "gan ga" -> "尴尬")
    // must NOT flip the target language to English. Kana / Hangul are unambiguous and may switch immediately.
    if (composing && detected === 'en') {
      return;
    }

    if (detected) {
      setSearchLang(detected);
      searchAutoLangRef.current = detected;
      setSearchAutoLang(detected);
    } else if (searchAutoLangRef.current) {
      // Fallback for 3rd-party mobile IMEs that emit Latin pinyin before committing Hanzi without compositionstart:
      // once Hanzi is committed, restore the user's preferred target language instead of stranding on English.
      setSearchLang(preferredSearchLangRef.current);
      searchAutoLangRef.current = null;
      setSearchAutoLang(null);
    }
  }, []);

  const handleSearchQueryChange = (val: string, nativeIsComposing = false) => {
    setSearchQuery(val);
    if (!searchOpen) setSearchOpen(true);
    if (!val.trim()) {
      isComposingRef.current = false;
      setIsSearchComposing(false);
    }
    applySearchLangForValue(val, isComposingRef.current || nativeIsComposing);
  };

  const handleSearchManualLang = (nextLang: Lang) => {
    preferredSearchLangRef.current = nextLang;
    setSearchLang(nextLang);
    // Lock against auto-detection only while non-empty foreign text is currently in the input
    const script = detectInputScript(searchQuery);
    searchManualLockRef.current = script === 'ja' || script === 'en' || script === 'ko';
    searchAutoLangRef.current = null;
    setSearchAutoLang(null);
  };

  // Global keyboard shortcuts (Ctrl/Cmd + K focuses top Omni-Search, Esc closes overlays)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (excerptEditorOpen) {
          setExcerptEditorOpen(false);
          setEditingExcerpt(null);
        } else if (captureOpen) {
          setCaptureOpen(false);
          setEditingItem(null);
          setCapturePrefill(null);
        } else if (detailStack.length > 0) {
          setDetailStack([]);
        } else if (searchOpen) {
          setSearchOpen(false);
          searchInputRef.current?.blur();
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        focusOmniSearch();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [excerptEditorOpen, captureOpen, detailStack.length, searchOpen, focusOmniSearch]);

  const openQuickCapture = useCallback(
    (lang?: Lang) => {
      setEditingItem(null);
      setCapturePrefill(null);
      setCaptureInitialLang(lang ?? activeLang);
      setCaptureOpen(true);
    },
    [activeLang],
  );

  const openPrefilledCapture = useCallback(
    (prefill: Partial<CaptureWordInput>) => {
      setEditingItem(null);
      setCapturePrefill(prefill);
      setCaptureInitialLang(prefill.lang ?? activeLang);
      setCaptureOpen(true);
    },
    [activeLang],
  );

  const openEdit = useCallback((item: VocabItem) => {
    setCapturePrefill(null);
    setEditingItem(item);
    setCaptureInitialLang(item.lang);
    setCaptureOpen(true);
  }, []);

  const openCreateExcerpt = useCallback(
    (lang?: Lang) => {
      setEditingExcerpt(null);
      setExcerptInitialLang(lang ?? activeLang);
      setExcerptEditorOpen(true);
    },
    [activeLang],
  );

  const openEditExcerpt = useCallback((excerpt: ExcerptItem) => {
    setEditingExcerpt(excerpt);
    setExcerptInitialLang(excerpt.lang);
    setExcerptEditorOpen(true);
  }, []);

  const openDetail = useCallback((item: VocabItem) => {
    setDetailStack([{ kind: 'word', id: item.id }]);
  }, []);

  const navigateDetail = useCallback((item: VocabItem) => {
    setDetailStack((prev) => [...prev, { kind: 'word', id: item.id }]);
  }, []);

  const openExcerptDetail = useCallback((excerpt: ExcerptItem) => {
    setDetailStack([{ kind: 'excerpt', id: excerpt.id }]);
  }, []);

  const pushExcerptDetail = useCallback((excerpt: ExcerptItem) => {
    setDetailStack((prev) => [...prev, { kind: 'excerpt', id: excerpt.id }]);
  }, []);

  const goBackDetail = useCallback(() => {
    setDetailStack((prev) => prev.slice(0, -1));
  }, []);

  const showIosBanner = useMemo(
    () => isIosSafariNonStandalone() && !settings.dismissedIosPwaTip,
    [settings.dismissedIosPwaTip],
  );

  const isDetailOpen = Boolean(currentDetailItem || currentDetailExcerpt);
  const hideSearchBar = isDetailOpen && !searchOpen;

  const goHome = useCallback(() => {
    setDetailStack([]);
    setSearchOpen(false);
    setCaptureOpen(false);
    setExcerptEditorOpen(false);
    setEditingItem(null);
    setEditingExcerpt(null);
    setCapturePrefill(null);
    searchInputRef.current?.blur();
    selectTab('review');
  }, [selectTab]);

  const searchLangCfg = LANG_CONFIG[searchLang];
  const searchInputScript = detectInputScript(searchQuery);
  const searchPillIsReverseZh =
    searchInputScript === 'hanzi' &&
    (searchLang === 'en' || searchLang === 'ko' || looksClearlyChinese(searchQuery));

  return (
    <div className="app-shell bg-[var(--bg-base)] text-[var(--text-primary)]">
      {/* Global Toast */}
      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />

      {/* Top iOS Anti-Blur Header: solid opaque bg matching theme-color + snug safe-top spacing */}
      <header
        ref={headerRef}
        className="z-[60] shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] pt-safe"
      >
        <div
          className={`mx-auto max-w-2xl px-4 pt-1 transition-[padding] duration-250 ease-out ${
            hideSearchBar ? 'pb-2' : 'pb-2.5'
          }`}
        >
          {/* Row 1: Brand Title + Theme Switch (smoothly collapses like iOS Notes/Search when search opens) */}
          <div
            aria-hidden={searchOpen}
            className={`grid transition-[grid-template-rows,opacity,margin] duration-250 ease-out ${
              searchOpen
                ? 'pointer-events-none mb-0 grid-rows-[0fr] opacity-0'
                : hideSearchBar
                  ? 'mb-0 grid-rows-[1fr] opacity-100'
                  : 'mb-2.5 grid-rows-[1fr] opacity-100'
            }`}
          >
            <div className="overflow-hidden">
              <div className="flex h-8 items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={goHome}
                  aria-label="返回 TriLex 首页"
                  className="flex min-w-0 items-center gap-2 active:scale-[0.97]"
                >
                  <div className="flex shrink-0 flex-col gap-[3px]" aria-hidden="true">
                    <span className="h-[3px] w-4 rounded-full bg-[var(--ja-accent)]" />
                    <span className="h-[3px] w-3 rounded-full bg-[var(--en-accent)]" />
                    <span className="h-[3px] w-2 rounded-full bg-[var(--ko-accent)]" />
                  </div>
                  <span className="font-en shrink-0 text-[19px] font-bold tracking-tight text-[var(--text-primary)]">
                    TriLex
                  </span>
                  <span className="shrink-0 whitespace-nowrap rounded-md bg-[var(--bg-elevated)]/80 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-[var(--text-muted)]">
                    日 · 英 · 韩
                  </span>
                </button>

                <div className="flex shrink-0 items-center gap-1.5">
                  {cloudSyncState.user && (
                    <button
                      type="button"
                      onClick={() => openStatsSettings('cloud-sync-settings')}
                      title={
                        cloudSyncState.status === 'syncing'
                          ? '正在同步云端词库'
                          : cloudSyncState.status === 'offline' || cloudSyncState.pendingCount > 0
                            ? `离线缓存中（待同步 ${cloudSyncState.pendingCount} 条）`
                            : `云端已同步 · ${cloudSyncState.user.email}`
                      }
                      aria-label="查看云同步状态"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] active:scale-95 hover:text-[var(--text-primary)]"
                    >
                      {cloudSyncState.status === 'syncing' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--en-accent)]" />
                      ) : cloudSyncState.status === 'offline' || cloudSyncState.pendingCount > 0 ? (
                        <CloudOff className="h-3.5 w-3.5 text-amber-400" />
                      ) : (
                        <Cloud className="h-3.5 w-3.5 text-emerald-400" />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      handleUpdateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
                    }
                    aria-label="切换深浅色主题"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] active:scale-95 hover:text-[var(--text-primary)]"
                  >
                    {settings.theme === 'dark' ? (
                      <Sun className="h-3.5 w-3.5" />
                    ) : (
                      <Moon className="h-3.5 w-3.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={toggleStatsSettings}
                    aria-label="统计与设置"
                    aria-pressed={activeTab === 'stats'}
                    title="统计与设置"
                    data-testid="open-settings-btn"
                    className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition active:scale-95 ${
                      activeTab === 'stats'
                        ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Settings className="h-3.5 w-3.5" />
                    {needsBackupReminder && activeTab !== 'stats' && (
                      <span
                        aria-hidden="true"
                        title="建议导出 JSON 备份"
                        className="pointer-events-none absolute top-0.5 right-0.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-[var(--bg-surface)]"
                      />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Row 2: Full-Width Apple-Style Omni-Search Bar (smoothly collapses when viewing word details) */}
          <div
            aria-hidden={hideSearchBar}
            className={`grid transition-[grid-template-rows,opacity] duration-250 ease-out ${
              hideSearchBar
                ? 'pointer-events-none grid-rows-[0fr] opacity-0'
                : 'grid-rows-[1fr] opacity-100'
            }`}
          >
            <div className="overflow-hidden">
              <div className="flex items-center gap-2">
                <div className="relative flex min-w-0 flex-1 items-center">
                  <Search className="pointer-events-none absolute left-3.5 h-4 w-4 text-[var(--text-muted)]" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    enterKeyHint="search"
                    lang={searchLangCfg.htmlLang}
                    value={searchQuery}
                    onFocus={() => setSearchOpen(true)}
                    onBlur={() => {
                      if (isComposingRef.current) {
                        isComposingRef.current = false;
                        setIsSearchComposing(false);
                      }
                    }}
                    onCompositionStart={() => {
                      isComposingRef.current = true;
                      setIsSearchComposing(true);
                    }}
                    onCompositionEnd={(e) => {
                      isComposingRef.current = false;
                      setIsSearchComposing(false);
                      const finalVal = e.currentTarget.value;
                      setSearchQuery(finalVal);
                      applySearchLangForValue(finalVal, false);
                    }}
                    onChange={(e) =>
                      handleSearchQueryChange(
                        e.target.value,
                        Boolean((e.nativeEvent as InputEvent).isComposing),
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && !isComposingRef.current) {
                        e.preventDefault();
                        setSearchOpen(true);
                        setSearchSubmitCounter((c) => c + 1);
                      }
                    }}
                    placeholder="查日/英/韩，或输中文译外文..."
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    className={`${searchLangCfg.fontClass} h-10 w-full rounded-[14px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-20 pl-10 text-sm text-[var(--text-primary)] placeholder:font-zh placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--border-strong)] focus:outline-none`}
                  />

                  <div className="absolute right-2 flex items-center gap-1.5">
                    {searchQuery ? (
                      <button
                        type="button"
                        onClick={() => {
                          isComposingRef.current = false;
                          setIsSearchComposing(false);
                          setSearchQuery('');
                          searchManualLockRef.current = false;
                          if (searchAutoLangRef.current) {
                            setSearchLang(preferredSearchLangRef.current);
                            searchAutoLangRef.current = null;
                            setSearchAutoLang(null);
                          }
                          searchInputRef.current?.focus();
                        }}
                        aria-label="清空查词输入"
                        className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] active:scale-95 hover:text-[var(--text-primary)]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <kbd className="font-mono-tech hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] sm:inline-block">
                        ⌘K
                      </kbd>
                    )}

                    {/* Current detected/selected target lang pill */}
                    <button
                      type="button"
                      onClick={() => {
                        const next: Lang = searchLang === 'ja' ? 'en' : searchLang === 'en' ? 'ko' : 'ja';
                        handleSearchManualLang(next);
                        setSearchOpen(true);
                      }}
                      title={
                        searchPillIsReverseZh
                          ? `当前：中译${searchLangCfg.zhName} · 点击切换目标语种`
                          : '点击切换查词/翻译目标语种'
                      }
                      style={{
                        color: searchLangCfg.accentVar,
                        backgroundColor: searchLangCfg.softVar,
                        borderColor: searchLangCfg.borderVar,
                      }}
                      className="flex h-6 min-w-6 items-center justify-center rounded-lg border px-1.5 text-[11px] font-bold leading-none whitespace-nowrap active:scale-95"
                    >
                      {searchPillIsReverseZh ? `→${searchLangCfg.shortLabel}` : searchLangCfg.shortLabel}
                    </button>
                  </div>
                </div>

                {/* Smooth Cancel button on the right when Omni-Search is open */}
                {searchOpen && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      searchInputRef.current?.blur();
                    }}
                    className="animate-fade-in shrink-0 whitespace-nowrap rounded-xl px-2 py-2 text-[14px] font-medium text-[var(--text-primary)] active:opacity-60"
                  >
                    取消
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Unified Omni-Search Overlay Panel (Local Vault Hit + Parallel Online Dictionary + AI Deep Parse) */}
      {searchOpen && (
        <OmniSearchCenter
          query={searchQuery}
          lang={searchLang}
          autoDetectedLang={searchAutoLang}
          isComposing={isSearchComposing}
          submitCounter={searchSubmitCounter}
          allItems={allItems}
          settings={settings}
          onChangeLang={handleSearchManualLang}
          onOpenDetail={openDetail}
          onManualCapture={(prefill) => {
            setSearchOpen(false);
            openPrefilledCapture(prefill);
          }}
          onOpenAiSettings={() => openStatsSettings('dict-ai-settings')}
          onClose={() => {
            setSearchOpen(false);
            searchInputRef.current?.blur();
          }}
          onNotify={notify}
          onDataChanged={bumpNowTick}
        />
      )}

      {/* Scrollable Main Content Area */}
      <main className="scroll-touch flex-1 overflow-y-auto overscroll-y-contain">
        <div className="mx-auto flex min-h-full max-w-2xl flex-col px-4 pt-3.5 pb-4">
          {/* Subtle iOS Safari "Add to Home Screen" banner */}
          {showIosBanner && (
            <div className="mb-3 flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs">
              <p className="font-zh leading-snug text-[var(--text-secondary)]">
                点击底部 <Share className="mx-0.5 inline h-3.5 w-3.5 align-text-bottom text-[var(--en-accent)]" />
                「添加到主屏幕」，全屏离线使用；建议定期{' '}
                <button
                  type="button"
                  onClick={() => openStatsSettings('backup-settings')}
                  className="font-semibold text-[var(--en-accent)] underline underline-offset-2"
                >
                  导出备份
                </button>{' '}
                以防数据丢失
              </p>
              <button
                type="button"
                onClick={() => handleUpdateSettings({ dismissedIosPwaTip: true })}
                aria-label="关闭提示"
                className="shrink-0 rounded-full p-1 text-[var(--text-muted)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {!ready ? (
            <div className="flex h-64 items-center justify-center text-xs text-[var(--text-muted)]">
              正在加载本地词库...
            </div>
          ) : (
            <>
              {activeTab === 'review' && (
                <ReviewView
                  activeLang={activeLang}
                  onChangeLang={setActiveLang}
                  allItems={allItems}
                  todayReviewedByLang={todayReviewedByLang}
                  todayTotalReviewed={todayTotalReviewed}
                  nowTick={nowTick}
                  onBumpNowTick={bumpNowTick}
                  settings={settings}
                  onUpdateSettings={handleUpdateSettings}
                  onEditItem={openEdit}
                  onOpenDetail={openDetail}
                  onQuickCapture={(l) => focusOmniSearch(l)}
                  onNotify={notify}
                />
              )}

              {activeTab === 'inbox' && (
                <InboxView
                  allItems={allItems}
                  settings={settings}
                  onEditItem={openEdit}
                  onOpenDetail={openDetail}
                  onQuickCapture={(l) => focusOmniSearch(l)}
                  onOpenAiSettings={() => openStatsSettings('dict-ai-settings')}
                  onDataChanged={bumpNowTick}
                  onNotify={notify}
                />
              )}

              {activeTab === 'library' && (
                <LibraryView
                  allItems={allItems}
                  nowTick={nowTick}
                  speechRate={settings.speechRate}
                  onOpenDetail={openDetail}
                  onNotify={notify}
                />
              )}

              {activeTab === 'excerpts' && (
                <ExcerptsView
                  excerpts={allExcerpts}
                  excerptWords={allExcerptWords}
                  allItems={allItems}
                  nowTick={nowTick}
                  cloudSyncing={cloudSyncState.status === 'syncing'}
                  onOpenExcerpt={openExcerptDetail}
                  onCreateExcerpt={openCreateExcerpt}
                  onTogglePin={handleToggleExcerptPin}
                />
              )}

              {activeTab === 'stats' && (
                <StatsSettingsView
                  allItems={allItems}
                  excerptsCount={allExcerpts.length}
                  reviewLogs={reviewLogs}
                  nowTick={nowTick}
                  settings={settings}
                  cloud={cloudSyncState}
                  onUpdateSettings={handleUpdateSettings}
                  onCloudSignIn={handleCloudSignIn}
                  onCloudSignUp={handleCloudSignUp}
                  onCloudSignOut={handleCloudSignOut}
                  onCloudSyncNow={() => syncCloudNow({ silent: false, force: true })}
                  onListApiTokens={handleListApiTokens}
                  onCreateApiToken={handleCreateApiToken}
                  onRevokeApiToken={handleRevokeApiToken}
                  onNotify={notify}
                />
              )}
            </>
          )}
        </div>
      </main>

      {/* Floating iOS Capsule Tab Bar — sits comfortably above Home Indicator with full standalone height */}
      <div className="z-40 shrink-0 px-3.5 pt-1.5 dock-bottom">
        <nav
          aria-label="主导航"
          className="ios-glass mx-auto grid h-[58px] max-w-2xl grid-cols-5 items-center rounded-[24px] border border-[var(--border-strong)]/80 px-1.5 shadow-[0_10px_32px_rgba(0,0,0,0.34)] ring-1 ring-white/[0.04]"
        >
          <TabItem
            icon={Layers}
            label="复习"
            active={activeTab === 'review'}
            badge={totalDue > 0 ? totalDue : undefined}
            onClick={() => selectTab('review')}
          />
          <TabItem
            icon={Inbox}
            label="收件箱"
            active={activeTab === 'inbox'}
            badge={inboxCount > 0 ? inboxCount : undefined}
            badgeTone="amber"
            onClick={() => selectTab('inbox')}
          />

          {/* Center Monochrome High-Contrast Omni-Search / Quick Capture Trigger */}
          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => focusOmniSearch()}
              onContextMenu={(e) => {
                e.preventDefault();
                openQuickCapture();
              }}
              aria-label="查词与录入生词"
              className="flex h-10 w-12 items-center justify-center rounded-2xl bg-[var(--text-primary)] text-[var(--bg-base)] shadow-md transition active:scale-90"
            >
              <Plus className="h-5 w-5 stroke-[2.4]" />
            </button>
          </div>

          <TabItem
            icon={BookOpen}
            label="词库"
            active={activeTab === 'library'}
            onClick={() => selectTab('library')}
          />
          <TabItem
            icon={ScrollText}
            label="摘录"
            active={activeTab === 'excerpts'}
            onClick={() => selectTab('excerpts')}
          />
        </nav>
      </div>

      {/* Manual Capture / Full Edit Bottom Sheet */}
      {captureOpen && (
        <QuickCaptureSheet
          key={
            editingItem
              ? `edit-${editingItem.id}`
              : capturePrefill
                ? `prefill-${capturePrefill.term ?? 'x'}-${captureInitialLang}`
                : `new-${captureInitialLang}`
          }
          initialLang={captureInitialLang}
          defaultStatus={settings.defaultCaptureStatus}
          editItem={editingItem}
          prefill={capturePrefill}
          allItems={allItems}
          onClose={() => {
            setCaptureOpen(false);
            setEditingItem(null);
            setCapturePrefill(null);
          }}
          onSaved={(item, info) => {
            bumpNowTick();
            if (info.isEdit) {
              notify(`已更新「${item.term}」`, 'success');
            } else if (info.wasDuplicate) {
              notify(`「${item.term}」遭遇次数 +1（共 ${item.encounterCount} 次）`, 'success');
            } else {
              notify(
                `已将「${item.term}」存入${item.status === 'inbox' ? '收件箱' : '正式复习库'}`,
                'success',
              );
            }
          }}
          onOpenExisting={(existing) => openDetail(existing)}
          onNotify={notify}
        />
      )}

      {/* Excerpt Create / Edit Bottom Sheet */}
      {excerptEditorOpen && (
        <ExcerptEditorSheet
          key={editingExcerpt ? `edit-ex-${editingExcerpt.id}` : `new-ex-${excerptInitialLang}`}
          initialLang={excerptInitialLang}
          editExcerpt={editingExcerpt}
          initialLinkedWordIds={editingExcerptLinkedWordIds}
          allItems={allItems}
          settings={settings}
          onClose={() => {
            setExcerptEditorOpen(false);
            setEditingExcerpt(null);
          }}
          onSaved={(_saved, isEdit) => {
            bumpNowTick();
            notify(isEdit ? '已更新摘录' : '已保存新摘录', 'success');
          }}
          onNotify={notify}
        />
      )}

      {/* Word Detail & Cross-Language Cognate + Source Excerpts Sheet */}
      <WordDetailSheet
        item={currentDetailItem}
        allItems={allItems}
        linkedExcerpts={linkedExcerptsForDetailWord}
        speechRate={settings.speechRate}
        canGoBack={detailStack.length > 1}
        onGoBack={goBackDetail}
        onNavigateItem={navigateDetail}
        onOpenExcerpt={pushExcerptDetail}
        onEdit={(item) => {
          setDetailStack([]);
          openEdit(item);
        }}
        onDeleteItem={handleDeleteVocabWithUndo}
        onClose={() => setDetailStack([])}
        onNotify={notify}
      />

      {/* Full Excerpt Detail & Grammar / Phrase Notes Sheet */}
      <ExcerptDetailSheet
        key={currentDetailExcerpt?.id ?? 'no-excerpt'}
        excerpt={currentDetailExcerpt}
        linkedWords={linkedWordsForDetailExcerpt}
        speechRate={settings.speechRate}
        canGoBack={detailStack.length > 1}
        onGoBack={goBackDetail}
        onClose={() => setDetailStack([])}
        onEdit={openEditExcerpt}
        onTogglePin={handleToggleExcerptPin}
        onDelete={handleDeleteExcerptWithUndo}
        onOpenWord={navigateDetail}
        onDataChanged={bumpNowTick}
        onNotify={notify}
      />
    </div>
  );
}

interface TabItemProps {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  active: boolean;
  badge?: number;
  badgeTone?: 'default' | 'amber';
  onClick: () => void;
}

function TabItem({
  icon: Icon,
  label,
  active,
  badge,
  badgeTone = 'default',
  onClick,
}: TabItemProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative flex h-full flex-col items-center justify-center gap-0.5 transition active:scale-95 ${
        active ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
      }`}
    >
      <div className="relative">
        <Icon className={`h-5 w-5 ${active ? 'stroke-[2.2]' : 'stroke-[1.75]'}`} />
        {badge !== undefined && (
          <span
            className={`font-mono-tech absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold leading-none ${
              badgeTone === 'amber'
                ? 'bg-amber-500 text-zinc-950'
                : 'bg-[var(--text-primary)] text-[var(--bg-base)]'
            }`}
          >
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </div>
      <span className={`font-zh text-[10px] ${active ? 'font-semibold' : 'font-medium'}`}>
        {label}
      </span>
    </button>
  );
}
