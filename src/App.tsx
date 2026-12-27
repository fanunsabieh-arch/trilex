import { useLiveQuery } from 'dexie-react-hooks';
import {
  BarChart3,
  BookOpen,
  Inbox,
  Layers,
  Moon,
  Plus,
  Search,
  Share,
  Sun,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QuickCaptureSheet } from './components/capture/QuickCaptureSheet';
import { InboxView } from './components/inbox/InboxView';
import { LibraryView } from './components/library/LibraryView';
import { WordDetailSheet } from './components/library/WordDetailSheet';
import { ReviewView } from './components/review/ReviewView';
import { OmniSearchCenter } from './components/search/OmniSearchCenter';
import { ToastBanner, type ToastAction, type ToastMessage } from './components/shared/ToastBanner';
import { StatsSettingsView } from './components/stats/StatsSettingsView';
import {
  db,
  deleteVocabItemWithSnapshot,
  ensureInitialized,
  loadSettings,
  restoreDeletedVocabItem,
  saveSettings,
  type CaptureWordInput,
} from './db/database';
import { isCardDue } from './services/fsrsService';
import { initSpeechVoices } from './services/ttsService';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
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

type TabId = 'review' | 'inbox' | 'library' | 'stats';

export default function App() {
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>('review');
  const [activeLang, setActiveLang] = useState<Lang>('ja');
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);

  // Omni-Search state (unified lookup + local vault search)
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchLang, setSearchLang] = useState<Lang>('ja');
  const [searchAutoLang, setSearchAutoLang] = useState<Lang | null>(null);
  const [searchManualLock, setSearchManualLock] = useState(false);
  const [searchSubmitCounter, setSearchSubmitCounter] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const headerRef = useRef<HTMLElement>(null);

  // Manual Capture / Edit Sheet states
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureInitialLang, setCaptureInitialLang] = useState<Lang>('ja');
  const [capturePrefill, setCapturePrefill] = useState<Partial<CaptureWordInput> | null>(null);
  const [editingItem, setEditingItem] = useState<VocabItem | null>(null);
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

  // Word detail stack (supports hopping between cross-language cognates with Back support)
  const [detailStack, setDetailStack] = useState<string[]>([]);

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
      setDetailStack([]);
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

  // Initialize DB, seed starter data on first launch, load settings, warm TTS voices
  useEffect(() => {
    let active = true;
    const cleanupVoices = initSpeechVoices();

    (async () => {
      await ensureInitialized();
      const loaded = await loadSettings();
      if (!active) return;
      setSettings(loaded);
      setReady(true);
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
      meta.setAttribute('content', settings.theme === 'dark' ? '#0A0B0E' : '#F6F7F9');
    }
  }, [settings.theme]);

  const handleUpdateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    await saveSettings(patch);
  }, []);

  // Live reactive IndexedDB queries
  const allItems = useLiveQuery(() => db.vocab.toArray(), [], [] as VocabItem[]);
  const reviewLogs = useLiveQuery(() => db.reviewLogs.toArray(), [], []);

  const currentDetailId = detailStack[detailStack.length - 1] ?? null;
  const currentDetailItem = useMemo(
    () => (currentDetailId ? allItems.find((i) => i.id === currentDetailId) ?? null : null),
    [allItems, currentDetailId],
  );

  // Derived badge counters
  const { totalDue, inboxCount, todayReviewedByLang } = useMemo(() => {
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

    return { totalDue: due, inboxCount: inbox, todayReviewedByLang: byLang };
  }, [allItems, reviewLogs, nowTick]);

  const focusOmniSearch = useCallback(
    (prefillLang?: Lang) => {
      if (prefillLang) {
        setSearchLang(prefillLang);
        setSearchManualLock(false);
        setSearchAutoLang(null);
      } else if (!searchQuery.trim()) {
        setSearchLang(activeLang);
      }
      setSearchOpen(true);
      window.setTimeout(() => searchInputRef.current?.focus(), 20);
    },
    [activeLang, searchQuery],
  );

  const handleSearchQueryChange = (val: string) => {
    setSearchQuery(val);
    if (!searchOpen) setSearchOpen(true);
    if (!val.trim()) {
      setSearchManualLock(false);
      setSearchAutoLang(null);
      return;
    }
    if (!searchManualLock) {
      // Only auto-switch on explicit foreign script (Kana / Hangul / Latin).
      // Pure Hanzi preserves the user's chosen target language (JA / EN / KO) for ZH -> Foreign lookup!
      const detected = detectLanguage(val, { defaultKanjiToJa: false });
      if (detected) {
        setSearchLang(detected);
        setSearchAutoLang(detected);
      } else {
        setSearchAutoLang(null);
      }
    }
  };

  const handleSearchManualLang = (nextLang: Lang) => {
    setSearchLang(nextLang);
    // Lock against auto-detection only while non-empty foreign text is currently in the input
    const script = detectInputScript(searchQuery);
    setSearchManualLock(script === 'ja' || script === 'en' || script === 'ko');
    setSearchAutoLang(null);
  };

  // Global keyboard shortcuts (Ctrl/Cmd + K focuses top Omni-Search, Esc closes overlays)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (captureOpen) {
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
  }, [captureOpen, detailStack.length, searchOpen, focusOmniSearch]);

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

  const openDetail = useCallback((item: VocabItem) => {
    setDetailStack([item.id]);
  }, []);

  const navigateDetail = useCallback((item: VocabItem) => {
    setDetailStack((prev) => [...prev, item.id]);
  }, []);

  const goBackDetail = useCallback(() => {
    setDetailStack((prev) => prev.slice(0, -1));
  }, []);

  const showIosBanner = useMemo(
    () => isIosSafariNonStandalone() && !settings.dismissedIosPwaTip,
    [settings.dismissedIosPwaTip],
  );

  const isDetailOpen = Boolean(currentDetailItem);
  const hideSearchBar = isDetailOpen && !searchOpen;

  const goHome = useCallback(() => {
    setDetailStack([]);
    setSearchOpen(false);
    setCaptureOpen(false);
    setEditingItem(null);
    setCapturePrefill(null);
    searchInputRef.current?.blur();
    setActiveTab('review');
  }, []);

  const searchLangCfg = LANG_CONFIG[searchLang];
  const searchInputScript = detectInputScript(searchQuery);
  const searchPillIsReverseZh =
    searchInputScript === 'hanzi' &&
    (searchLang === 'en' || searchLang === 'ko' || looksClearlyChinese(searchQuery));

  return (
    <div className="app-shell bg-[var(--bg-base)] text-[var(--text-primary)]">
      {/* Global Toast */}
      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />

      {/* Top iOS Anti-Blur Header: Apple-style 2-row layout (Row 1 brand smoothly collapses while searching) */}
      <header
        ref={headerRef}
        className="ios-glass z-[60] shrink-0 border-b border-[var(--border-subtle)] pt-safe"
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
              <div className="flex h-8 items-center justify-between">
                <button
                  type="button"
                  onClick={goHome}
                  aria-label="返回 TriLex 首页"
                  className="flex items-center gap-2.5 active:scale-[0.97]"
                >
                  <div className="flex flex-col gap-[3px]" aria-hidden="true">
                    <span className="h-[3px] w-4 rounded-full bg-[var(--ja-accent)]" />
                    <span className="h-[3px] w-3 rounded-full bg-[var(--en-accent)]" />
                    <span className="h-[3px] w-2 rounded-full bg-[var(--ko-accent)]" />
                  </div>
                  <span className="font-en text-[19px] font-bold tracking-tight text-[var(--text-primary)]">
                    TriLex
                  </span>
                  <span className="rounded-md bg-[var(--bg-elevated)]/80 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-[var(--text-muted)]">
                    日 · 英 · 韩
                  </span>
                </button>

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
                    onChange={(e) => handleSearchQueryChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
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
                          setSearchQuery('');
                          setSearchManualLock(false);
                          setSearchAutoLang(null);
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
          submitCounter={searchSubmitCounter}
          allItems={allItems}
          settings={settings}
          onChangeLang={handleSearchManualLang}
          onOpenDetail={openDetail}
          onManualCapture={(prefill) => {
            setSearchOpen(false);
            openPrefilledCapture(prefill);
          }}
          onOpenAiSettings={() => {
            setActiveTab('stats');
            window.setTimeout(() => {
              document.getElementById('dict-ai-settings')?.scrollIntoView({ behavior: 'smooth' });
            }, 80);
          }}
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
                「添加到主屏幕」，全屏离线使用；建议定期导出备份以防数据丢失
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
                  onOpenAiSettings={() => {
                    setActiveTab('stats');
                    window.setTimeout(() => {
                      document.getElementById('dict-ai-settings')?.scrollIntoView({ behavior: 'smooth' });
                    }, 80);
                  }}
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

              {activeTab === 'stats' && (
                <StatsSettingsView
                  allItems={allItems}
                  reviewLogs={reviewLogs}
                  nowTick={nowTick}
                  settings={settings}
                  onUpdateSettings={handleUpdateSettings}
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
            onClick={() => setActiveTab('review')}
          />
          <TabItem
            icon={Inbox}
            label="收件箱"
            active={activeTab === 'inbox'}
            badge={inboxCount > 0 ? inboxCount : undefined}
            badgeTone="amber"
            onClick={() => setActiveTab('inbox')}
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
            onClick={() => setActiveTab('library')}
          />
          <TabItem
            icon={BarChart3}
            label="统计"
            active={activeTab === 'stats'}
            onClick={() => setActiveTab('stats')}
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

      {/* Word Detail & Cross-Language Cognate Constellation Sheet */}
      <WordDetailSheet
        item={currentDetailItem}
        allItems={allItems}
        speechRate={settings.speechRate}
        canGoBack={detailStack.length > 1}
        onGoBack={goBackDetail}
        onNavigateItem={navigateDetail}
        onEdit={(item) => {
          setDetailStack([]);
          openEdit(item);
        }}
        onDeleteItem={handleDeleteVocabWithUndo}
        onClose={() => setDetailStack([])}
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
