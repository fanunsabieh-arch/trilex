import { useLiveQuery } from 'dexie-react-hooks';
import {
  BarChart3,
  BookOpen,
  Inbox,
  Layers,
  Moon,
  Plus,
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
import { ToastBanner, type ToastMessage } from './components/shared/ToastBanner';
import { StatsSettingsView } from './components/stats/StatsSettingsView';
import { db, ensureInitialized, loadSettings, saveSettings } from './db/database';
import { isCardDue } from './services/fsrsService';
import { initSpeechVoices } from './services/ttsService';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type Lang,
  type VocabItem,
} from './types/vocab';
import { getLocalDayKey, isIosSafariNonStandalone, LANG_CONFIG } from './utils/langUtils';

type TabId = 'review' | 'inbox' | 'library' | 'stats';

export default function App() {
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>('review');
  const [activeLang, setActiveLang] = useState<Lang>('ja');
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);

  // Sheet states
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureInitialLang, setCaptureInitialLang] = useState<Lang>('ja');
  const [editingItem, setEditingItem] = useState<VocabItem | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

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

  const notify = useCallback((text: string, tone: ToastMessage['tone'] = 'info') => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ id: Date.now(), text, tone });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3400);
  }, []);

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

  // Global keyboard shortcuts (desktop convenience)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (captureOpen) {
          setCaptureOpen(false);
          setEditingItem(null);
        } else if (detailStack.length > 0) {
          setDetailStack([]);
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setEditingItem(null);
        setCaptureInitialLang(activeLang);
        setCaptureOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [captureOpen, detailStack.length, activeLang]);

  const openQuickCapture = useCallback(
    (lang?: Lang) => {
      setEditingItem(null);
      setCaptureInitialLang(lang ?? activeLang);
      setCaptureOpen(true);
    },
    [activeLang],
  );

  const openEdit = useCallback((item: VocabItem) => {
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

  return (
    <div className="fixed inset-0 flex flex-col overflow-hidden bg-[var(--bg-base)] text-[var(--text-primary)]">
      {/* Global Toast */}
      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />

      {/* Minimalist Fixed iOS Glass Header (pushed clear of iOS status-bar progressive blur) */}
      <header className="ios-glass z-30 shrink-0 border-b border-[var(--border-subtle)] pt-safe">
        <div className="mx-auto flex h-12 max-w-2xl items-center justify-between px-4">
          <div className="flex items-center gap-2.5">
            {/* Brand Tri-Bar Mark */}
            <div className="flex flex-col gap-[3px]" aria-hidden="true">
              <span className="h-[3px] w-4 rounded-full bg-[var(--ja-accent)]" />
              <span className="h-[3px] w-3 rounded-full bg-[var(--en-accent)]" />
              <span className="h-[3px] w-2 rounded-full bg-[var(--ko-accent)]" />
            </div>
            <span className="font-en text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
              TriLex
            </span>
            <span className="hidden rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)] sm:inline-block">
              日 · 英 · 韩
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden text-[11px] text-[var(--text-muted)] sm:inline">
              Local-First · 离线可用
            </span>
            <button
              type="button"
              onClick={() =>
                handleUpdateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
              }
              aria-label="切换深浅色主题"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] active:scale-95 hover:text-[var(--text-primary)]"
            >
              {settings.theme === 'dark' ? (
                <Sun className="h-3.5 w-3.5" />
              ) : (
                <Moon className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Scrollable Main Content Area */}
      <main className="scroll-touch flex-1 overflow-y-auto overscroll-y-contain">
        <div className="mx-auto flex min-h-full max-w-2xl flex-col px-4 pt-3.5 pb-4">
          {/* Subtle iOS Safari "Add to Home Screen" banner */}
          {showIosBanner && (
            <div className="mb-3 flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs">
              <p className="font-zh leading-snug text-[var(--text-secondary)]">
                点击底部 <Share className="mx-0.5 inline h-3.5 w-3.5 align-text-bottom text-[var(--en-accent)]" />
                「添加到主屏幕」，全屏离线使用并永久保存词库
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
                  onQuickCapture={openQuickCapture}
                  onNotify={notify}
                />
              )}

              {activeTab === 'inbox' && (
                <InboxView
                  allItems={allItems}
                  speechRate={settings.speechRate}
                  onEditItem={openEdit}
                  onOpenDetail={openDetail}
                  onQuickCapture={openQuickCapture}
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

      {/* Bottom iOS Native Tab Bar pinned cleanly inside fixed inset-0 */}
      <nav
        aria-label="主导航"
        className="ios-glass z-40 shrink-0 border-t border-[var(--border-subtle)] pb-safe"
      >
        <div className="mx-auto grid h-[62px] max-w-2xl grid-cols-5 items-center px-2">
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

          {/* Center Quick Capture FAB */}
          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => openQuickCapture()}
              aria-label="快速录入生词"
              style={{ backgroundColor: LANG_CONFIG[activeLang].accentVar }}
              className="flex h-11 w-14 items-center justify-center rounded-2xl text-white shadow-lg transition active:scale-90"
            >
              <Plus className="h-6 w-6 stroke-[2.5]" />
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
        </div>
      </nav>

      {/* Quick Capture / Full Edit Bottom Sheet */}
      {captureOpen && (
        <QuickCaptureSheet
          key={editingItem ? `edit-${editingItem.id}` : `new-${captureInitialLang}`}
          initialLang={captureInitialLang}
          defaultStatus={settings.defaultCaptureStatus}
          editItem={editingItem}
          allItems={allItems}
          onClose={() => {
            setCaptureOpen(false);
            setEditingItem(null);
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
