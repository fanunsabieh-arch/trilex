import {
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  Flame,
  Gauge,
  Link2,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  commitReview,
  setVocabStatus,
  undoLastReview,
  type ReviewUndoSnapshot,
} from '../../db/database';
import {
  applyFsrsReview,
  formatDueRelative,
  getFsrsStateLabel,
  getRetrievability,
  isCardDue,
  previewFsrsRatings,
} from '../../services/fsrsService';
import { speakText, stopSpeaking } from '../../services/ttsService';
import type {
  AppSettings,
  EnMeta,
  FsrsRating,
  JaMeta,
  KoMeta,
  Lang,
  VocabItem,
} from '../../types/vocab';
import {
  EN_REGISTER_LABELS,
  LANG_CONFIG,
  LANG_ORDER,
  stripClozeMarkers,
} from '../../utils/langUtils';
import { ClozeSentence } from '../shared/ClozeSentence';
import { LangBadge } from '../shared/LangBadge';
import { PitchAccentChart } from '../shared/PitchAccentChart';
import { SpeakButton } from '../shared/SpeakButton';

interface ReviewViewProps {
  activeLang: Lang;
  onChangeLang: (lang: Lang) => void;
  allItems: VocabItem[];
  todayReviewedByLang: Record<Lang, number>;
  todayTotalReviewed: number;
  nowTick: number;
  onBumpNowTick: () => void;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onEditItem: (item: VocabItem) => void;
  onOpenDetail: (item: VocabItem) => void;
  onQuickCapture: (lang: Lang) => void;
  onNotify: (text: string, tone?: 'info' | 'success' | 'warning') => void;
}

const SPEED_CYCLE = [0.75, 0.95, 1.1] as const;

export function ReviewView({
  activeLang,
  onChangeLang,
  allItems,
  todayReviewedByLang,
  todayTotalReviewed,
  nowTick,
  onBumpNowTick,
  settings,
  onUpdateSettings,
  onEditItem,
  onOpenDetail,
  onQuickCapture,
  onNotify,
}: ReviewViewProps) {
  const [revealedCardId, setRevealedCardId] = useState<string | null>(null);
  const [hintCardId, setHintCardId] = useState<string | null>(null);
  const [cognateCardId, setCognateCardId] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<ReviewUndoSnapshot[]>([]);

  // Strict per-language due queues
  const dueByLang = useMemo(() => {
    const map: Record<Lang, VocabItem[]> = { ja: [], en: [], ko: [] };
    for (const item of allItems) {
      if (isCardDue(item, nowTick)) {
        map[item.lang].push(item);
      }
    }
    // Sort: Learning/Relearning first, then overdue review, then new (higher encounterCount prioritized!)
    const sortQueue = (list: VocabItem[]) =>
      list.sort((a, b) => {
        const rank = (x: VocabItem) => (x.fsrs.state === 1 || x.fsrs.state === 3 ? 0 : x.fsrs.state === 2 ? 1 : 2);
        const rDiff = rank(a) - rank(b);
        if (rDiff !== 0) return rDiff;
        if (a.fsrs.state === 0 && b.fsrs.state === 0) {
          return b.encounterCount - a.encounterCount;
        }
        return a.fsrs.due - b.fsrs.due;
      });

    sortQueue(map.ja);
    sortQueue(map.en);
    sortQueue(map.ko);
    return map;
  }, [allItems, nowTick]);

  const activeQueue = dueByLang[activeLang];
  const currentCard = activeQueue[0] ?? null;
  const activeCfg = LANG_CONFIG[activeLang];

  const revealed = Boolean(currentCard && revealedCardId === currentCard.id);
  const showReadingHint = Boolean(currentCard && hintCardId === currentCard.id);
  const showCognates = Boolean(currentCard && cognateCardId === currentCard.id);

  // Next upcoming non-due active card in this language
  const nextUpcomingCard = useMemo(() => {
    const upcoming = allItems
      .filter((i) => i.lang === activeLang && i.status === 'active' && i.fsrs.due > nowTick)
      .sort((a, b) => a.fsrs.due - b.fsrs.due);
    return upcoming[0] ?? null;
  }, [allItems, activeLang, nowTick]);

  // Stop speech when switching cards or languages
  useEffect(() => {
    stopSpeaking();
  }, [currentCard?.id, activeLang]);

  const ratingPreviews = useMemo(() => {
    if (!currentCard) return [];
    return previewFsrsRatings(currentCard, nowTick, settings.desiredRetention);
  }, [currentCard, nowTick, settings.desiredRetention]);

  const linkedItems = useMemo(() => {
    if (!currentCard || currentCard.linkedIds.length === 0) return [];
    const byId = new Map(allItems.map((i) => [i.id, i]));
    return currentCard.linkedIds
      .map((id) => byId.get(id))
      .filter((i): i is VocabItem => i !== undefined && i.lang !== currentCard.lang);
  }, [currentCard, allItems]);

  const handleLanguageSwitch = (nextLang: Lang) => {
    if (nextLang === activeLang) return;
    stopSpeaking();
    setRevealedCardId(null);
    setHintCardId(null);
    setCognateCardId(null);
    onChangeLang(nextLang);
  };

  const handleReveal = () => {
    if (!currentCard || revealed) return;
    setRevealedCardId(currentCard.id);
    // Synchronous call inside tap handler so iOS Safari allows TTS playback
    if (settings.autoSpeakOnReveal) {
      speakText(currentCard.term, currentCard.lang, settings.speechRate, {
        onError: (msg) => onNotify(msg, 'warning'),
      });
    }
  };

  const handleRate = async (rating: FsrsRating) => {
    if (!currentCard) return;
    stopSpeaking();
    const now = Date.now();
    const nextFsrs = applyFsrsReview(currentCard, rating, now, settings.desiredRetention);
    const snapshot = await commitReview(currentCard, rating, nextFsrs, now);
    setUndoStack((prev) => [snapshot, ...prev.slice(0, 9)]);
    setRevealedCardId(null);
    setHintCardId(null);
    setCognateCardId(null);
    onBumpNowTick();
  };

  const handleUndo = async () => {
    const last = undoStack[0];
    if (!last) return;
    await undoLastReview(last);
    setUndoStack((prev) => prev.slice(1));
    setRevealedCardId(null);
    onBumpNowTick();
    onNotify('已撤销上一条复习评分', 'info');
  };

  const handleArchiveCard = async () => {
    if (!currentCard) return;
    stopSpeaking();
    await setVocabStatus(currentCard.id, 'archived');
    onNotify(`已斩词归档「${currentCard.term}」`, 'success');
  };

  const cycleSpeechRate = () => {
    const idx = SPEED_CYCLE.findIndex((r) => Math.abs(r - settings.speechRate) < 0.06);
    const next = SPEED_CYCLE[(idx + 1) % SPEED_CYCLE.length];
    onUpdateSettings({ speechRate: next });
    onNotify(`朗读语速已切换为 ${next}x`, 'info');
  };

  // Keyboard shortcuts for desktop convenience (Space reveal, 1-4 rate)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (!currentCard) return;
      if (e.code === 'Space' && !revealed) {
        e.preventDefault();
        handleReveal();
      } else if (revealed && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        void handleRate(Number(e.key) as FsrsRating);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const primaryContext = currentCard?.contexts[0];
  const useClozeFront = Boolean(settings.reviewClozeFirst && primaryContext);

  const ratingColors: Record<FsrsRating, string> = {
    1: 'border-rose-500/35 bg-rose-500/12 text-rose-400 active:bg-rose-500/20',
    2: 'border-amber-500/35 bg-amber-500/12 text-amber-400 active:bg-amber-500/20',
    3: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-400 active:bg-emerald-500/20',
    4: 'border-sky-500/35 bg-sky-500/12 text-sky-400 active:bg-sky-500/20',
  };

  const otherLangsWithDue = LANG_ORDER.filter((l) => l !== activeLang && dueByLang[l].length > 0);
  const retrievability = currentCard ? getRetrievability(currentCard, nowTick) : null;
  const { totalDueCount, inboxCount, archivedCount } = useMemo(() => {
    let inbox = 0;
    let archived = 0;
    for (const item of allItems) {
      if (item.status === 'inbox') inbox += 1;
      else if (item.status === 'archived') archived += 1;
    }
    return {
      totalDueCount: dueByLang.ja.length + dueByLang.en.length + dueByLang.ko.length,
      inboxCount: inbox,
      archivedCount: archived,
    };
  }, [allItems, dueByLang]);

  return (
    <div className="flex flex-1 flex-col gap-3.5">
      {/* Strict Single-Language Segmented Control */}
      <div className="space-y-2">
        <div
          role="tablist"
          aria-label="分语种复习切换"
          className="grid grid-cols-3 gap-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
        >
          {LANG_ORDER.map((l) => {
            const cfg = LANG_CONFIG[l];
            const dueCount = dueByLang[l].length;
            const active = activeLang === l;
            return (
              <button
                key={l}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => handleLanguageSwitch(l)}
                style={
                  active
                    ? {
                        backgroundColor: cfg.softVar,
                        borderColor: cfg.borderVar,
                        color: cfg.accentVar,
                      }
                    : undefined
                }
                className={`flex h-10 items-center justify-center gap-1.5 rounded-xl border px-2 text-[13px] font-semibold transition active:scale-[0.98] ${
                  active
                    ? ''
                    : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span lang={cfg.htmlLang} className={cfg.fontClass}>
                  {cfg.nativeName}
                </span>
                <span
                  className={`font-mono-tech inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-bold ${
                    dueCount > 0
                      ? active
                        ? 'bg-black/20 text-current'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  {dueCount}
                </span>
              </button>
            );
          })}
        </div>

        {/* Quiet utility strip: Cloze mode, Speech Speed, Undo */}
        <div className="flex items-center justify-between gap-2 px-1 text-xs">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onUpdateSettings({ reviewClozeFirst: !settings.reviewClozeFirst })}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition active:scale-95 ${
                settings.reviewClozeFirst
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <Sparkles className="h-3 w-3 opacity-80" />
              {settings.reviewClozeFirst ? '语境挖空优先' : '词条直测'}
            </button>
            <button
              type="button"
              onClick={cycleSpeechRate}
              className="font-mono-tech inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] text-[var(--text-secondary)] active:scale-95 hover:bg-[var(--bg-elevated)]"
            >
              <Gauge className="h-3 w-3 opacity-75" />
              {settings.speechRate}x
            </button>
          </div>

          <div className="flex items-center gap-2">
            {undoStack.length > 0 && (
              <button
                type="button"
                onClick={handleUndo}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] active:scale-95 hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
                撤销
              </button>
            )}
            <span
              data-testid="review-today-count"
              title={`统计口径：今日全语种复习总次数（当前${activeCfg.zhName} ${todayReviewedByLang[activeLang]} 次），与统计页保持一致`}
              className="font-mono-tech text-[11px] text-[var(--text-muted)]"
            >
              今日复习 {todayTotalReviewed} 次
              {todayTotalReviewed > 0 && todayReviewedByLang[activeLang] !== todayTotalReviewed
                ? `（${activeCfg.shortLabel} ${todayReviewedByLang[activeLang]}）`
                : ''}
            </span>
          </div>
        </div>

        {/* Quiet count scope explanation when review due count differs from total library */}
        {(inboxCount > 0 || archivedCount > 0 || totalDueCount !== allItems.length) && (
          <p className="font-zh px-1 text-[11px] text-[var(--text-muted)]">
            待复习 {totalDueCount} 词（仅含正式库到期词；词库共 {allItems.length} 词，不含收件箱 {inboxCount} 与已斩词 {archivedCount}）
          </p>
        )}
      </div>

      {/* Main Card Area or Caught-Up State */}
      {currentCard ? (
        <div className="flex flex-1 flex-col justify-between gap-3.5 pb-1">
          <div
            key={currentCard.id}
            className="animate-card-pop flex flex-1 flex-col rounded-[28px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-5 shadow-sm"
          >
            {/* Card Header Telemetry */}
            <div className="flex items-center justify-between gap-2 pb-4">
              <div className="flex flex-wrap items-center gap-1.5">
                <LangBadge lang={currentCard.lang} variant="native" size="xs" />
                <span className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                  {getFsrsStateLabel(currentCard.fsrs.state)}
                </span>
                {currentCard.encounterCount > 1 && (
                  <span className="font-mono-tech inline-flex items-center gap-0.5 rounded-md bg-amber-500/12 px-1.5 py-0.5 text-[11px] font-semibold text-amber-400">
                    <Flame className="h-3 w-3" />×{currentCard.encounterCount}
                  </span>
                )}
                {retrievability !== null && (
                  <span className="font-mono-tech text-[11px] text-[var(--text-muted)]">
                    R {Math.round(retrievability * 100)}%
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onEditItem(currentCard)}
                  aria-label="编辑词条"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleArchiveCard}
                  aria-label="斩词归档"
                  title="斩词归档"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-emerald-400"
                >
                  <Archive className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* ================= FRONT SIDE (UNREVEALED) ================= */}
            {!revealed ? (
              <div
                onClick={handleReveal}
                className="flex flex-1 cursor-pointer flex-col items-center justify-center py-6 text-center"
              >
                {useClozeFront && primaryContext ? (
                  <div className="w-full max-w-md space-y-6 text-left">
                    <div className="text-center text-[11px] font-medium tracking-[0.14em] text-[var(--text-muted)] uppercase">
                      语境挖空 · {activeCfg.zhName}
                    </div>
                    <div className="px-1 py-2">
                      <ClozeSentence
                        sentence={primaryContext.sentence}
                        item={currentCard}
                        masked
                        source={primaryContext.source}
                        showTranslation={false}
                        size="lg"
                      />
                    </div>

                    {/* Optional non-spoiler hint pills */}
                    <div
                      className="flex flex-wrap items-center justify-center gap-2.5 pt-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setHintCardId((id) => (id === currentCard.id ? null : currentCard.id))
                        }
                        className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/80 px-3.5 text-xs text-[var(--text-secondary)] active:scale-95"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        {showReadingHint
                          ? primaryContext.translation || '暂无译文提示'
                          : '查看句意提示'}
                      </button>
                      <SpeakButton
                        text={currentCard.term}
                        lang={currentCard.lang}
                        rate={settings.speechRate}
                        size="sm"
                        label="听发音"
                        onWarning={(m) => onNotify(m, 'warning')}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-4">
                    <h1
                      lang={activeCfg.htmlLang}
                      className={`${activeCfg.fontClass} text-4xl font-bold tracking-tight text-[var(--text-primary)] sm:text-5xl`}
                    >
                      {currentCard.term}
                    </h1>

                    {/* Language-appropriate non-spoiler hint on front */}
                    <div
                      className="flex items-center gap-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <SpeakButton
                        text={currentCard.term}
                        lang={currentCard.lang}
                        rate={settings.speechRate}
                        label="朗读"
                        onWarning={(m) => onNotify(m, 'warning')}
                      />
                      {currentCard.lang === 'ja' &&
                        (currentCard.meta as JaMeta).reading &&
                        (currentCard.meta as JaMeta).reading !== currentCard.term && (
                          <button
                            type="button"
                            onClick={() =>
                              setHintCardId((id) => (id === currentCard.id ? null : currentCard.id))
                            }
                            className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 text-xs font-medium text-[var(--text-secondary)] active:scale-95"
                          >
                            {showReadingHint ? (
                              <span lang="ja" className="font-ja text-sm text-[var(--ja-accent)]">
                                {(currentCard.meta as JaMeta).reading}
                              </span>
                            ) : (
                              '假名提示'
                            )}
                          </button>
                        )}
                    </div>
                  </div>
                )}

                <p className="mt-8 text-xs text-[var(--text-muted)]">轻点卡片或下方按钮查看完整解析</p>
              </div>
            ) : (
              /* ================= BACK SIDE (REVEALED) ================= */
              <div className="animate-fade-in flex flex-1 flex-col gap-4">
                {/* Term Header + Speak */}
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-baseline gap-2.5">
                      <h1
                        lang={activeCfg.htmlLang}
                        className={`${activeCfg.fontClass} text-3xl font-bold tracking-tight text-[var(--text-primary)]`}
                      >
                        {currentCard.term}
                      </h1>
                      {currentCard.lang === 'en' && (currentCard.meta as EnMeta).phonetic && (
                        <span className="font-mono-tech text-sm text-[var(--text-secondary)]">
                          {(currentCard.meta as EnMeta).phonetic}
                        </span>
                      )}
                    </div>

                    {/* JA Reading + Pitch Chart + POS + Paired Verb */}
                    {currentCard.lang === 'ja' && (() => {
                      const m = currentCard.meta as JaMeta;
                      return (
                        <div className="space-y-2 pt-0.5">
                          {m.reading && m.pitchAccent ? (
                            <PitchAccentChart reading={m.reading} pitchAccent={m.pitchAccent} />
                          ) : m.reading ? (
                            <div lang="ja" className="font-ja text-base font-medium text-[var(--ja-accent)]">
                              {m.reading}
                            </div>
                          ) : null}
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            {m.pos && (
                              <span className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[var(--text-secondary)]">
                                {m.pos}
                              </span>
                            )}
                            {m.pairedVerb && (
                              <span
                                lang="ja"
                                className="font-ja rounded-md border border-[var(--ja-border)] bg-[var(--ja-soft)] px-2 py-0.5 text-[var(--ja-accent)]"
                              >
                                对应：{m.pairedVerb}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    {/* EN Register */}
                    {currentCard.lang === 'en' && (() => {
                      const m = currentCard.meta as EnMeta;
                      return (
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          {m.register && (
                            <span className="rounded-md border border-[var(--en-border)] bg-[var(--en-soft)] px-2 py-0.5 font-medium text-[var(--en-accent)]">
                              {EN_REGISTER_LABELS[m.register]}
                            </span>
                          )}
                        </div>
                      );
                    })()}

                    {/* KO Actual Pronunciation + Hanja + Base Form */}
                    {currentCard.lang === 'ko' && (() => {
                      const m = currentCard.meta as KoMeta;
                      return (
                        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs">
                          {m.actualPronunciation && (
                            <span
                              lang="ko"
                              className="font-ko rounded-lg border border-[var(--ko-border)] bg-[var(--ko-soft)] px-2.5 py-1 text-sm font-semibold text-[var(--ko-accent)]"
                            >
                              实际读音 {m.actualPronunciation}
                            </span>
                          )}
                          {m.hanja && (
                            <span
                              lang="ko"
                              className="font-hanja rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-sm font-semibold text-[var(--text-primary)]"
                            >
                              漢字 {m.hanja}
                            </span>
                          )}
                          {m.baseForm && m.baseForm !== currentCard.term && (
                            <span lang="ko" className="font-ko rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[var(--text-secondary)]">
                              原形：{m.baseForm}
                            </span>
                          )}
                          {m.pos && (
                            <span className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[var(--text-secondary)]">
                              {m.pos}
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  <SpeakButton
                    text={currentCard.term}
                    lang={currentCard.lang}
                    rate={settings.speechRate}
                    onWarning={(m) => onNotify(m, 'warning')}
                  />
                </div>

                {/* Meaning Block */}
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-4 py-3">
                  <p className="font-zh text-base font-semibold leading-snug text-[var(--text-primary)]">
                    {currentCard.meaning || '（暂无释义，可点击右上角编辑补充）'}
                  </p>
                  {currentCard.lang === 'en' && (currentCard.meta as EnMeta).nuance && (
                    <p className="font-zh mt-2 border-t border-[var(--border-subtle)] pt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {(currentCard.meta as EnMeta).nuance}
                    </p>
                  )}
                </div>

                {/* EN Collocations (Tappable to Speak!) */}
                {currentCard.lang === 'en' && (currentCard.meta as EnMeta).collocations.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-medium text-[var(--text-muted)]">
                      核心搭配（点按朗读）
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {(currentCard.meta as EnMeta).collocations.map((col) => (
                        <button
                          key={col}
                          type="button"
                          onClick={() =>
                            speakText(col, 'en', settings.speechRate, {
                              onError: (m) => onNotify(m, 'warning'),
                            })
                          }
                          lang="en"
                          className="font-en inline-flex items-center gap-1.5 rounded-xl border border-[var(--en-border)] bg-[var(--en-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--en-accent)] active:scale-95"
                        >
                          <Volume2 className="h-3 w-3 opacity-80" />
                          {col}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Context Sentences */}
                {currentCard.contexts.length > 0 && (
                  <div className="space-y-2">
                    <span className="text-[11px] font-medium text-[var(--text-muted)]">
                      语境例句 ({currentCard.contexts.length})
                    </span>
                    <div className="space-y-2">
                      {currentCard.contexts.slice(0, 3).map((ctx) => (
                        <div
                          key={ctx.id}
                          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/75 p-3.5"
                        >
                          <ClozeSentence
                            sentence={ctx.sentence}
                            item={currentCard}
                            masked={false}
                            translation={ctx.translation}
                            source={ctx.source}
                            speechRate={settings.speechRate}
                            allowSpeak
                            onSpeakWarning={(m) => onNotify(m, 'warning')}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Post-Reveal Collapsible Cross-Language Cognate Drawer */}
                {linkedItems.length > 0 && (
                  <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60">
                    <button
                      type="button"
                      onClick={() =>
                        setCognateCardId((id) => (id === currentCard.id ? null : currentCard.id))
                      }
                      className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-[var(--text-secondary)]"
                    >
                      <span className="flex items-center gap-1.5">
                        <Link2 className="h-3.5 w-3.5 text-[var(--en-accent)]" />
                        跨语种同源关联 ({linkedItems.length})
                      </span>
                      {showCognates ? (
                        <ChevronUp className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                    </button>
                    {showCognates && (
                      <div className="animate-fade-in space-y-2 border-t border-[var(--border-subtle)] p-3">
                        {linkedItems.map((linked) => {
                          const lc = LANG_CONFIG[linked.lang];
                          return (
                            <div
                              key={linked.id}
                              className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
                            >
                              <button
                                type="button"
                                onClick={() => onOpenDetail(linked)}
                                className="min-w-0 flex-1 text-left"
                              >
                                <div className="flex items-center gap-2">
                                  <LangBadge lang={linked.lang} size="xs" />
                                  <span
                                    lang={lc.htmlLang}
                                    className={`${lc.fontClass} truncate text-sm font-semibold text-[var(--text-primary)]`}
                                  >
                                    {linked.term}
                                  </span>
                                  {linked.lang === 'ja' && (linked.meta as JaMeta).reading && (
                                    <span lang="ja" className="font-ja text-xs text-[var(--text-muted)]">
                                      {(linked.meta as JaMeta).reading}
                                    </span>
                                  )}
                                  {linked.lang === 'ko' && (linked.meta as KoMeta).hanja && (
                                    <span className="font-hanja text-xs text-[var(--text-muted)]">
                                      {(linked.meta as KoMeta).hanja}
                                    </span>
                                  )}
                                </div>
                                <p className="font-zh mt-0.5 truncate text-xs text-[var(--text-secondary)]">
                                  {linked.meaning}
                                </p>
                              </button>
                              <SpeakButton
                                text={stripClozeMarkers(linked.term)}
                                lang={linked.lang}
                                rate={settings.speechRate}
                                size="sm"
                                onWarning={(m) => onNotify(m, 'warning')}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Thumb-Zone Bottom Action Dock */}
          <div className="sticky bottom-0 z-20 pt-1.5">
            {!revealed ? (
              <button
                type="button"
                onClick={handleReveal}
                style={{
                  backgroundColor: activeCfg.softVar,
                  borderColor: activeCfg.borderVar,
                  color: activeCfg.accentVar,
                }}
                className="flex h-[52px] w-full items-center justify-center rounded-2xl border text-[15px] font-semibold tracking-wide backdrop-blur-md transition active:scale-[0.985]"
              >
                显示答案
              </button>
            ) : (
              <div className="grid grid-cols-4 gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-1.5 shadow-xl backdrop-blur-md">
                {ratingPreviews.map((rp) => (
                  <button
                    key={rp.rating}
                    type="button"
                    onClick={() => handleRate(rp.rating)}
                    className={`flex min-h-[54px] flex-col items-center justify-center rounded-xl border px-1 py-1.5 transition active:scale-95 ${ratingColors[rp.rating]}`}
                  >
                    <span className="text-[13px] font-bold leading-tight">{rp.label}</span>
                    <span className="font-mono-tech mt-0.5 text-[11px] opacity-85">
                      {rp.intervalText}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ================= ALL CAUGHT UP STATE ================= */
        <div className="flex flex-1 flex-col items-center justify-center rounded-[26px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-12 text-center">
          <div
            style={{ backgroundColor: activeCfg.softVar, color: activeCfg.accentVar }}
            className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl"
          >
            <CheckCircle2 className="h-7 w-7" />
          </div>
          <h2 className="font-zh text-lg font-bold text-[var(--text-primary)]">
            {activeCfg.zhName}当前已全部复习完毕
          </h2>
          <p className="font-zh mt-1.5 max-w-xs text-xs leading-relaxed text-[var(--text-secondary)]">
            今日已复习 {todayTotalReviewed} 次（{activeCfg.zhName} {todayReviewedByLang[activeLang]} 次）。
            {nextUpcomingCard
              ? `下一张到期卡片：${formatDueRelative(nextUpcomingCard.fsrs.due, nowTick)}。`
              : '去快速录入新词，或将收件箱中的生词转入正式复习库吧。'}
          </p>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            {otherLangsWithDue.map((other) => (
              <button
                key={other}
                type="button"
                onClick={() => handleLanguageSwitch(other)}
                style={{
                  borderColor: LANG_CONFIG[other].borderVar,
                  backgroundColor: LANG_CONFIG[other].softVar,
                  color: LANG_CONFIG[other].accentVar,
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold active:scale-95"
              >
                切换复习 {LANG_CONFIG[other].nativeName} ({dueByLang[other].length})
              </button>
            ))}
            <button
              type="button"
              onClick={() => onQuickCapture(activeLang)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 text-xs font-semibold text-[var(--text-primary)] active:scale-95"
            >
              <Plus className="h-4 w-4" />
              录入{activeCfg.zhName}新词
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
