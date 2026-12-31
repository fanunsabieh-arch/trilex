import {
  ArrowLeft,
  Check,
  ChevronRight,
  Flame,
  Link2,
  Pencil,
  Plus,
  RotateCcw,
  ScrollText,
  Search,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  createId,
  setVocabStatus,
  toggleBidirectionalLink,
  updateVocabItem,
} from '../../db/database';
import {
  createInitialFsrs,
  formatDueRelative,
  getFsrsStateLabel,
  getRetrievability,
} from '../../services/fsrsService';
import { speakText } from '../../services/ttsService';
import type { EnMeta, ExcerptItem, JaMeta, KoMeta, VocabItem, WordStatus } from '../../types/vocab';
import { getExcerptDisplayTitle } from '../../utils/excerptUtils';
import {
  EN_REGISTER_LABELS,
  findSmartCognateCandidates,
  LANG_CONFIG,
  stripClozeMarkers,
} from '../../utils/langUtils';
import { formatPosTagLabel, getEffectivePosTags } from '../../utils/posUtils';
import { ClozeSentence } from '../shared/ClozeSentence';
import { LangBadge } from '../shared/LangBadge';
import { PitchAccentChart } from '../shared/PitchAccentChart';
import { SpeakButton } from '../shared/SpeakButton';

interface WordDetailSheetProps {
  item: VocabItem | null;
  allItems: VocabItem[];
  linkedExcerpts?: ExcerptItem[];
  speechRate: number;
  canGoBack: boolean;
  onGoBack: () => void;
  onNavigateItem: (item: VocabItem) => void;
  onOpenExcerpt?: (excerpt: ExcerptItem) => void;
  onEdit: (item: VocabItem) => void;
  onDeleteItem: (item: VocabItem) => void;
  onClose: () => void;
  onNotify: (text: string, tone?: 'info' | 'success' | 'warning') => void;
}

export function WordDetailSheet({
  item,
  allItems,
  linkedExcerpts = [],
  speechRate,
  canGoBack,
  onGoBack,
  onNavigateItem,
  onOpenExcerpt,
  onEdit,
  onDeleteItem,
  onClose,
  onNotify,
}: WordDetailSheetProps) {
  const [showLinkPicker, setShowLinkPicker] = useState(false);
  const [linkSearch, setLinkSearch] = useState('');
  const [showAddContext, setShowAddContext] = useState(false);
  const [newSentence, setNewSentence] = useState('');
  const [newTranslation, setNewTranslation] = useState('');
  const [newSource, setNewSource] = useState('');

  const linkedItems = useMemo(() => {
    if (!item) return [];
    const byId = new Map(allItems.map((x) => [x.id, x]));
    return item.linkedIds
      .map((id) => byId.get(id))
      .filter((x): x is VocabItem => Boolean(x));
  }, [item, allItems]);

  const smartCandidates = useMemo(() => {
    if (!item || !showLinkPicker) return [];
    return findSmartCognateCandidates(item, allItems).filter(
      (c) => !item.linkedIds.includes(c.item.id),
    );
  }, [item, allItems, showLinkPicker]);

  const crossLangSearchResults = useMemo(() => {
    if (!item || !showLinkPicker) return [];
    const q = linkSearch.trim().toLowerCase();
    return allItems
      .filter((x) => {
        if (x.id === item.id || x.lang === item.lang) return false;
        if (!q) return true;
        return (
          x.term.toLowerCase().includes(q) ||
          x.meaning.toLowerCase().includes(q) ||
          (x.lang === 'ja' && (x.meta as JaMeta).reading?.toLowerCase().includes(q)) ||
          (x.lang === 'ko' && (x.meta as KoMeta).hanja?.toLowerCase().includes(q))
        );
      })
      .slice(0, 12);
  }, [item, allItems, showLinkPicker, linkSearch]);

  if (!item) return null;

  const cfg = LANG_CONFIG[item.lang];
  const retrievability = getRetrievability(item);
  const posTags = getEffectivePosTags(item);

  const handleBumpEncounter = async () => {
    await updateVocabItem(item.id, { encounterCount: item.encounterCount + 1 });
    onNotify(`遭遇次数 +1（共 ${item.encounterCount + 1} 次）`, 'success');
  };

  const handleStatusChange = async (next: WordStatus) => {
    await setVocabStatus(item.id, next);
    const label = next === 'active' ? '正式复习库' : next === 'inbox' ? '收件箱' : '已斩词归档';
    onNotify(`已移至${label}`, 'success');
  };

  const handleToggleLink = async (target: VocabItem) => {
    const linked = await toggleBidirectionalLink(item.id, target.id);
    onNotify(
      linked
        ? `已双向关联「${item.term}」↔「${target.term}」`
        : `已解除「${item.term}」与「${target.term}」的关联`,
      'success',
    );
  };

  const handleAppendContext = async () => {
    const s = newSentence.trim();
    if (!s) return;
    await updateVocabItem(item.id, {
      contexts: [
        {
          id: createId('ctx'),
          sentence: s,
          translation: newTranslation.trim() || undefined,
          source: newSource.trim() || undefined,
          addedAt: Date.now(),
        },
        ...item.contexts,
      ],
    });
    setNewSentence('');
    setNewTranslation('');
    setNewSource('');
    setShowAddContext(false);
    onNotify('已添加语境例句', 'success');
  };

  const handleResetFsrs = async () => {
    await updateVocabItem(item.id, { fsrs: createInitialFsrs(Date.now()) });
    onNotify('已重置该词条的 FSRS 复习进度', 'info');
  };

  const handleDelete = () => {
    onDeleteItem(item);
  };

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-[55] flex items-end justify-center bg-black/65 backdrop-blur-xs transition-[top] duration-250 ease-out sm:items-center sm:p-4"
      style={{ top: 'var(--omni-header-height, 64px)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${item.term} 词条详情`}
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-up flex h-full max-h-full w-full max-w-2xl flex-col overflow-hidden bg-[var(--bg-surface)] shadow-2xl sm:h-auto sm:max-h-[86dvh] sm:max-w-lg sm:rounded-3xl sm:border sm:border-[var(--border-strong)]"
      >
        {/* Crisp Sub-Navigation Bar with clear Exit / Back button */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={canGoBack ? onGoBack : onClose}
              aria-label={canGoBack ? '返回上一词条' : '退出词条详情'}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-3 text-xs font-semibold text-[var(--text-primary)] active:scale-95"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {canGoBack ? '上一词' : '返回'}
            </button>
            <LangBadge lang={item.lang} variant="native" size="sm" />
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onEdit(item)}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-3 text-xs font-medium text-[var(--text-primary)] active:scale-95"
            >
              <Pencil className="h-3.5 w-3.5" />
              编辑
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="退出详情"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] active:scale-95 hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="scroll-touch flex-1 space-y-4 overflow-y-auto px-4 py-4 pb-safe">
          {/* Hero Term & TTS */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-baseline gap-2.5">
                <h2
                  lang={cfg.htmlLang}
                  className={`${cfg.fontClass} text-3xl font-bold tracking-tight text-[var(--text-primary)]`}
                >
                  {item.term}
                </h2>
                {item.needs_completion && (
                  <span
                    data-testid="word-needs-completion-badge"
                    className="rounded-md border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-[11px] font-semibold text-amber-400"
                  >
                    待补全
                  </span>
                )}
                {item.lang === 'en' && (item.meta as EnMeta).phonetic && (
                  <span className="font-mono-tech text-sm text-[var(--text-secondary)]">
                    {(item.meta as EnMeta).phonetic}
                  </span>
                )}
              </div>

              {/* JA Details */}
              {item.lang === 'ja' && (() => {
                const m = item.meta as JaMeta;
                return (
                  <div className="space-y-2">
                    {m.reading && m.pitchAccent ? (
                      <PitchAccentChart reading={m.reading} pitchAccent={m.pitchAccent} />
                    ) : m.reading ? (
                      <p lang="ja" className="font-ja text-base font-medium text-[var(--ja-accent)]">
                        {m.reading}
                      </p>
                    ) : null}
                    {m.pairedVerb && (
                      <div className="flex flex-wrap gap-1.5 text-xs">
                        <span
                          lang="ja"
                          className="font-ja rounded-md border border-[var(--ja-border)] bg-[var(--ja-soft)] px-2 py-0.5 text-[var(--ja-accent)]"
                        >
                          对应：{m.pairedVerb}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* EN Details */}
              {item.lang === 'en' && (item.meta as EnMeta).register && (
                <span className="inline-block rounded-md border border-[var(--en-border)] bg-[var(--en-soft)] px-2 py-0.5 text-xs font-medium text-[var(--en-accent)]">
                  {EN_REGISTER_LABELS[(item.meta as EnMeta).register!]}
                </span>
              )}

              {/* KO Details */}
              {item.lang === 'ko' && (() => {
                const m = item.meta as KoMeta;
                return (
                  <div className="flex flex-wrap gap-1.5 text-xs">
                    {m.actualPronunciation && (
                      <span
                        lang="ko"
                        className="font-ko rounded-lg border border-[var(--ko-border)] bg-[var(--ko-soft)] px-2.5 py-1 text-sm font-semibold text-[var(--ko-accent)]"
                      >
                        实读 {m.actualPronunciation}
                      </span>
                    )}
                    {m.hanja && (
                      <span className="font-hanja rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-sm font-semibold text-[var(--text-primary)]">
                        漢字 {m.hanja}
                      </span>
                    )}
                    {m.baseForm && m.baseForm !== item.term && (
                      <span lang="ko" className="font-ko rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[var(--text-secondary)]">
                        原形：{m.baseForm}
                      </span>
                    )}
                  </div>
                );
              })()}

              {/* Unified Two-Level POS Detail Badges (all 3 languages, supports multi-POS) */}
              {posTags.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5" data-testid="word-detail-pos-list">
                  {posTags.map((tag, idx) => (
                    <span
                      key={`${tag.coarse}-${tag.detail ?? ''}-${idx}`}
                      data-testid="word-detail-pos-tag"
                      className="inline-flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)]"
                    >
                      {formatPosTagLabel(tag)}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-col items-end gap-2">
              <SpeakButton
                text={item.term}
                lang={item.lang}
                rate={speechRate}
                onWarning={(m) => onNotify(m, 'warning')}
              />
              <button
                type="button"
                onClick={handleBumpEncounter}
                className="font-mono-tech inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-400 active:scale-95"
                title="再次遇到此词，遭遇次数 +1"
              >
                <Flame className="h-3 w-3" />
                遭遇 ×{item.encounterCount} (+1)
              </button>
            </div>
          </div>

          {/* Meaning & Nuance */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3.5">
            <p className="font-zh text-base font-semibold text-[var(--text-primary)]">
              {item.meaning || '（暂无释义）'}
            </p>
            {item.lang === 'en' && (item.meta as EnMeta).nuance && (
              <p className="font-zh mt-2 border-t border-[var(--border-subtle)] pt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                {(item.meta as EnMeta).nuance}
              </p>
            )}
          </div>

          {/* EN Collocations */}
          {item.lang === 'en' && (item.meta as EnMeta).collocations.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-xs font-medium text-[var(--text-secondary)]">核心搭配（点按朗读）</span>
              <div className="flex flex-wrap gap-1.5">
                {(item.meta as EnMeta).collocations.map((col) => (
                  <button
                    key={col}
                    type="button"
                    onClick={() =>
                      speakText(col, 'en', speechRate, {
                        onError: (m) => onNotify(m, 'warning'),
                      })
                    }
                    lang="en"
                    className="font-en inline-flex items-center gap-1.5 rounded-xl border border-[var(--en-border)] bg-[var(--en-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--en-accent)] active:scale-95"
                  >
                    <Volume2 className="h-3 w-3" />
                    {col}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Status Switcher */}
          <div className="grid grid-cols-3 gap-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-1.5">
            {(
              [
                { id: 'inbox', label: '收件箱' },
                { id: 'active', label: '正式库' },
                { id: 'archived', label: '已斩词' },
              ] as { id: WordStatus; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleStatusChange(opt.id)}
                className={`h-8 rounded-xl text-xs font-semibold transition ${
                  item.status === opt.id
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Context Sentences Section */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text-secondary)]">
                语境例句 ({item.contexts.length})
              </span>
              <button
                type="button"
                onClick={() => setShowAddContext((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)]"
              >
                <Plus className="h-3 w-3" />
                追加例句
              </button>
            </div>

            {showAddContext && (
              <div className="animate-fade-in space-y-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-base)] p-3">
                <textarea
                  rows={2}
                  lang={cfg.htmlLang}
                  value={newSentence}
                  onChange={(e) => setNewSentence(e.target.value)}
                  placeholder={cfg.sentencePlaceholder}
                  className={`${cfg.fontClass} w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:outline-none`}
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={newTranslation}
                    onChange={(e) => setNewTranslation(e.target.value)}
                    placeholder="可选译文"
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={newSource}
                    onChange={(e) => setNewSource(e.target.value)}
                    placeholder="来源"
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddContext(false)}
                    className="rounded-lg px-2.5 py-1 text-xs text-[var(--text-muted)]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={handleAppendContext}
                    className="rounded-lg bg-[var(--bg-elevated)] px-3 py-1 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]"
                  >
                    添加
                  </button>
                </div>
              </div>
            )}

            {item.contexts.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-4 text-center text-xs text-[var(--text-muted)]">
                暂无语境例句，点击右上角添加带 {'{{挖空}}'} 的真实原句
              </p>
            ) : (
              <div className="space-y-2">
                {item.contexts.map((ctx) => (
                  <div
                    key={ctx.id}
                    className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/80 p-3"
                  >
                    <ClozeSentence
                      sentence={ctx.sentence}
                      item={item}
                      translation={ctx.translation}
                      source={ctx.source}
                      speechRate={speechRate}
                      allowSpeak
                      onSpeakWarning={(m) => onNotify(m, 'warning')}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Source Excerpts Section (only rendered when linked excerpts exist) */}
          {linkedExcerpts.length > 0 && (
            <div
              data-testid="word-source-excerpts"
              className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/75 p-3.5"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                <ScrollText className="h-3.5 w-3.5 text-[var(--en-accent)]" />
                出处摘录 ({linkedExcerpts.length})
              </div>
              <div className="space-y-2">
                {linkedExcerpts.map((ex) => {
                  const exCfg = LANG_CONFIG[ex.lang];
                  const titleInfo = getExcerptDisplayTitle(ex);
                  return (
                    <button
                      key={ex.id}
                      type="button"
                      data-testid="word-source-excerpt-card"
                      onClick={() => onOpenExcerpt?.(ex)}
                      className="group flex w-full items-start justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-left transition active:scale-[0.99] hover:border-[var(--border-strong)]"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <LangBadge lang={ex.lang} size="xs" />
                          <span
                            lang={titleInfo.isFallback ? exCfg.htmlLang : undefined}
                            className={`${
                              titleInfo.isFallback ? exCfg.fontClass : 'font-zh'
                            } line-clamp-1 text-xs font-bold text-[var(--text-primary)]`}
                          >
                            {titleInfo.text}
                          </span>
                          {ex.source && (
                            <span className="truncate rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                              {ex.source}
                            </span>
                          )}
                        </div>
                        <p
                          lang={exCfg.htmlLang}
                          className={`${exCfg.fontClass} line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]`}
                        >
                          {ex.originalText}
                        </p>
                      </div>
                      <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-[var(--text-muted)] transition group-hover:text-[var(--text-primary)]" />
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Cross-Language Bidirectional Cognate Constellation */}
          <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/70 p-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                <Link2 className="h-3.5 w-3.5 text-[var(--en-accent)]" />
                跨语种同源关联 ({linkedItems.length})
              </div>
              <button
                type="button"
                onClick={() => setShowLinkPicker((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]"
              >
                {showLinkPicker ? '完成关联' : '+ 管理关联'}
              </button>
            </div>

            {linkedItems.length > 0 ? (
              <div className="space-y-1.5">
                {linkedItems.map((linked) => {
                  const lc = LANG_CONFIG[linked.lang];
                  return (
                    <div
                      key={linked.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
                    >
                      <button
                        type="button"
                        onClick={() => onNavigateItem(linked)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-2">
                          <LangBadge lang={linked.lang} size="xs" />
                          <span
                            lang={lc.htmlLang}
                            className={`${lc.fontClass} text-sm font-bold text-[var(--text-primary)]`}
                          >
                            {linked.term}
                          </span>
                          {linked.lang === 'ko' && (linked.meta as KoMeta).hanja && (
                            <span className="font-hanja text-xs text-[var(--text-muted)]">
                              {(linked.meta as KoMeta).hanja}
                            </span>
                          )}
                          {linked.lang === 'ja' && (linked.meta as JaMeta).reading && (
                            <span lang="ja" className="font-ja text-xs text-[var(--text-muted)]">
                              {(linked.meta as JaMeta).reading}
                            </span>
                          )}
                        </div>
                        <p className="font-zh mt-0.5 truncate text-xs text-[var(--text-secondary)]">
                          {linked.meaning}
                        </p>
                      </button>

                      <div className="flex items-center gap-1">
                        <SpeakButton
                          text={stripClozeMarkers(linked.term)}
                          lang={linked.lang}
                          rate={speechRate}
                          size="sm"
                          onWarning={(m) => onNotify(m, 'warning')}
                        />
                        {showLinkPicker && (
                          <button
                            type="button"
                            onClick={() => handleToggleLink(linked)}
                            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-rose-500/15 hover:text-rose-400"
                            aria-label="解除关联"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              !showLinkPicker && (
                <p className="text-xs text-[var(--text-muted)]">
                  尚未关联其他语种同源词（如同源汉字词或外来语）
                </p>
              )
            )}

            {/* Cognate Picker */}
            {showLinkPicker && (
              <div className="animate-fade-in space-y-2.5 border-t border-[var(--border-subtle)] pt-2.5">
                {smartCandidates.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-medium text-[var(--text-muted)]">
                      智能推荐（汉字词/外来语/近义）
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {smartCandidates.map(({ item: cand, reason }) => (
                        <button
                          key={cand.id}
                          type="button"
                          onClick={() => handleToggleLink(cand)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs active:scale-95"
                        >
                          <LangBadge lang={cand.lang} size="xs" />
                          <span
                            lang={LANG_CONFIG[cand.lang].htmlLang}
                            className={`${LANG_CONFIG[cand.lang].fontClass} font-semibold text-[var(--text-primary)]`}
                          >
                            {cand.term}
                          </span>
                          <span className="text-[10px] text-[var(--text-muted)]">{reason}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={linkSearch}
                    onChange={(e) => setLinkSearch(e.target.value)}
                    placeholder="搜索其他语种词条进行双向关联..."
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2 pr-3 pl-8 text-xs text-[var(--text-primary)] focus:outline-none"
                  />
                </div>

                <div className="max-h-40 space-y-1 overflow-y-auto">
                  {crossLangSearchResults.map((cand) => {
                    const isLinked = item.linkedIds.includes(cand.id);
                    const lc = LANG_CONFIG[cand.lang];
                    return (
                      <button
                        key={cand.id}
                        type="button"
                        onClick={() => handleToggleLink(cand)}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left text-xs transition ${
                          isLinked
                            ? 'border-emerald-500/35 bg-emerald-500/10'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <LangBadge lang={cand.lang} size="xs" />
                          <span lang={lc.htmlLang} className={`${lc.fontClass} font-semibold text-[var(--text-primary)]`}>
                            {cand.term}
                          </span>
                          <span className="truncate text-[var(--text-muted)]">{cand.meaning}</span>
                        </div>
                        {isLinked ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        ) : (
                          <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Tags */}
          {item.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {item.tags.map((t) => (
                <span
                  key={t}
                  className="rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs text-[var(--text-secondary)]"
                >
                  #{t}
                </span>
              ))}
            </div>
          )}

          {/* FSRS Memory Telemetry */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/60 p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold text-[var(--text-muted)]">FSRS 记忆状态</span>
              <button
                type="button"
                onClick={handleResetFsrs}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
                重置进度
              </button>
            </div>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div className="rounded-xl bg-[var(--bg-surface)] p-2">
                <div className="text-[10px] text-[var(--text-muted)]">状态</div>
                <div className="mt-0.5 text-xs font-semibold text-[var(--text-primary)]">
                  {getFsrsStateLabel(item.fsrs.state)}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--bg-surface)] p-2">
                <div className="text-[10px] text-[var(--text-muted)]">稳定度</div>
                <div className="font-mono-tech mt-0.5 text-xs font-semibold text-[var(--text-primary)]">
                  {item.fsrs.stability > 0 ? `${item.fsrs.stability.toFixed(1)}d` : '-'}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--bg-surface)] p-2">
                <div className="text-[10px] text-[var(--text-muted)]">回忆率</div>
                <div className="font-mono-tech mt-0.5 text-xs font-semibold text-[var(--text-primary)]">
                  {retrievability !== null ? `${Math.round(retrievability * 100)}%` : '新词'}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--bg-surface)] p-2">
                <div className="text-[10px] text-[var(--text-muted)]">下次复习</div>
                <div className="font-mono-tech mt-0.5 text-[11px] font-semibold text-[var(--text-primary)]">
                  {item.status === 'active' ? formatDueRelative(item.fsrs.due) : '-'}
                </div>
              </div>
            </div>
          </div>

          {/* Instant Delete with 5s Undo Toast (no double-gate confirm dialog) */}
          <div className="flex items-center justify-between pt-1 pb-2">
            <button
              type="button"
              onClick={handleDelete}
              className="inline-flex items-center gap-1.5 rounded-xl px-2 py-1.5 text-xs text-[var(--text-muted)] transition active:scale-95 hover:bg-rose-500/10 hover:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除词条
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
