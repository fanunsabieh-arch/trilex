import {
  BookOpen,
  ChevronRight,
  Loader2,
  NotebookPen,
  Pin,
  Plus,
  ScrollText,
  Search,
  Tag,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ExcerptItem, ExcerptWordLink, Lang, VocabItem } from '../../types/vocab';
import { formatExcerptDate, getExcerptDisplayTitle } from '../../utils/excerptUtils';
import { LANG_CONFIG, LANG_ORDER } from '../../utils/langUtils';
import { LangBadge } from '../shared/LangBadge';

interface ExcerptsViewProps {
  excerpts: ExcerptItem[];
  excerptWords: ExcerptWordLink[];
  allItems: VocabItem[];
  nowTick: number;
  cloudSyncing: boolean;
  onOpenExcerpt: (excerpt: ExcerptItem) => void;
  onCreateExcerpt: (initialLang?: Lang) => void;
  onTogglePin: (excerpt: ExcerptItem) => void;
}

export function ExcerptsView({
  excerpts,
  excerptWords,
  allItems,
  nowTick,
  cloudSyncing,
  onOpenExcerpt,
  onCreateExcerpt,
  onTogglePin,
}: ExcerptsViewProps) {
  const [langFilter, setLangFilter] = useState<'all' | Lang>('all');
  const [query, setQuery] = useState('');
  const [tagFilter, setTagFilter] = useState<string | null>(null);

  // Count linked words per excerpt (only counting words that currently exist in vault)
  const wordCountByExcerpt = useMemo(() => {
    const existingWordIds = new Set(allItems.map((i) => i.id));
    const map = new Map<string, number>();
    for (const link of excerptWords) {
      if (!existingWordIds.has(link.wordId)) continue;
      map.set(link.excerptId, (map.get(link.excerptId) ?? 0) + 1);
    }
    return map;
  }, [excerptWords, allItems]);

  const countsByLang = useMemo(() => {
    const counts: Record<'all' | Lang, number> = { all: excerpts.length, ja: 0, en: 0, ko: 0 };
    for (const ex of excerpts) {
      counts[ex.lang] += 1;
    }
    return counts;
  }, [excerpts]);

  // Scope excerpts to current language first so tag filter & search strictly operate within current language
  const langScopedExcerpts = useMemo(() => {
    if (langFilter === 'all') return excerpts;
    return excerpts.filter((ex) => ex.lang === langFilter);
  }, [excerpts, langFilter]);

  const scopedTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ex of langScopedExcerpts) {
      for (const t of ex.tags) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [langScopedExcerpts]);

  const activeTagFilter =
    tagFilter && scopedTags.some(([t]) => t === tagFilter) ? tagFilter : null;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return langScopedExcerpts
      .filter((ex) => {
        if (activeTagFilter && !ex.tags.includes(activeTagFilter)) return false;
        if (!q) return true;
        if (ex.title?.toLowerCase().includes(q)) return true;
        if (ex.originalText.toLowerCase().includes(q)) return true;
        if (ex.translation?.toLowerCase().includes(q)) return true;
        if (ex.source?.toLowerCase().includes(q)) return true;
        if (ex.note?.toLowerCase().includes(q)) return true;
        if (ex.tags.some((t) => t.toLowerCase().includes(q))) return true;
        if (
          ex.grammarNotes.some(
            (g) =>
              g.point.toLowerCase().includes(q) || g.explanation.toLowerCase().includes(q),
          )
        ) {
          return true;
        }
        return false;
      })
      .sort((a, b) => {
        const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
        if (pinDiff !== 0) return pinDiff;
        if (a.pinned && b.pinned) {
          return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt;
        }
        return b.createdAt - a.createdAt || b.updatedAt - a.updatedAt;
      });
  }, [langScopedExcerpts, activeTagFilter, query]);

  const handleSelectLang = (next: 'all' | Lang) => {
    setLangFilter(next);
    setTagFilter(null);
  };

  const searchPlaceholder =
    langFilter === 'all'
      ? '搜索全部摘录的标题、原文、译文、来源或语法备注...'
      : `仅在${LANG_CONFIG[langFilter].zhName}摘录中搜索标题、原文、译文、来源或备注...`;

  return (
    <div className="space-y-3.5" data-testid="excerpts-view">
      {/* Header Row */}
      <div className="flex items-center justify-between gap-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="font-zh text-lg font-bold text-[var(--text-primary)]">摘录</h1>
            {cloudSyncing && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--en-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--en-accent)]">
                <Loader2 className="h-3 w-3 animate-spin" />
                同步中
              </span>
            )}
          </div>
          <p className="font-zh text-xs text-[var(--text-secondary)]">
            留存完整语境、译文对照与语法短语笔记
          </p>
        </div>

        <button
          type="button"
          onClick={() => onCreateExcerpt(langFilter === 'all' ? undefined : langFilter)}
          data-testid="new-excerpt-btn"
          className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--text-primary)] px-3.5 text-xs font-semibold text-[var(--bg-base)] shadow-xs transition active:scale-95"
        >
          <Plus className="h-4 w-4 stroke-[2.3]" />
          新建摘录
        </button>
      </div>

      {/* Scoped Local Search Input */}
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={searchPlaceholder}
          aria-label="搜索摘录"
          data-testid="excerpts-search-input"
          className="font-zh w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2.5 pr-9 pl-10 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            aria-label="清除搜索"
            className="absolute top-1/2 right-3 -translate-y-1/2 rounded-full p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Sticky Language & Tag Filter Bar (reuses LibraryView language distinction style) */}
      <div className="sticky top-0 z-20 -mx-4 space-y-2 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-base)]/95 px-4 pt-1.5 pb-2.5 backdrop-blur-md">
        <div
          role="tablist"
          aria-label="按语种筛选摘录"
          className="no-scrollbar flex items-center gap-1.5 overflow-x-auto py-0.5"
        >
          {(['all', ...LANG_ORDER] as const).map((l) => {
            const active = langFilter === l;
            const cfg = l === 'all' ? null : LANG_CONFIG[l];
            return (
              <button
                key={l}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`excerpts-lang-${l}`}
                onClick={() => handleSelectLang(l)}
                style={
                  active && cfg
                    ? {
                        borderColor: cfg.borderVar,
                        backgroundColor: cfg.softVar,
                        color: cfg.accentVar,
                      }
                    : undefined
                }
                className={`inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition active:scale-95 ${
                  active
                    ? cfg
                      ? ''
                      : 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span lang={cfg?.htmlLang} className={cfg?.fontClass}>
                  {l === 'all' ? '全部' : cfg!.nativeName}
                </span>
                <span className="font-mono-tech text-[11px] opacity-75">{countsByLang[l]}</span>
              </button>
            );
          })}
        </div>

        {/* Scoped Tag Filter Row (only tags from current language view) */}
        {scopedTags.length > 0 && (
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <Tag className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            <button
              type="button"
              onClick={() => setTagFilter(null)}
              className={`h-6.5 shrink-0 whitespace-nowrap rounded-lg px-2 text-[11px] font-medium transition ${
                activeTagFilter === null
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              全部标签
            </button>
            {scopedTags.map(([tag, count]) => {
              const selected = activeTagFilter === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setTagFilter(selected ? null : tag)}
                  className={`inline-flex h-6.5 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 text-[11px] font-medium transition ${
                    selected
                      ? 'border-[var(--en-border)] bg-[var(--en-soft)] text-[var(--en-accent)]'
                      : 'border-transparent bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-subtle)]'
                  }`}
                >
                  <span>#{tag}</span>
                  <span className="font-mono-tech text-[10px] opacity-70">{count}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Results Scope Summary */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 px-0.5 text-[11px] text-[var(--text-muted)]">
        <span>
          共 {filtered.length} 条摘录
          {langFilter !== 'all' ? ` · 仅显示${LANG_CONFIG[langFilter].zhName}` : ''}
          {activeTagFilter ? ` · #${activeTagFilter}` : ''}
        </span>
        {(query || activeTagFilter) && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setTagFilter(null);
            }}
            className="text-[var(--en-accent)] hover:underline"
          >
            清除筛选
          </button>
        )}
      </div>

      {/* Large Excerpt Cards (Single Column) */}
      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-12 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
            <ScrollText className="h-6 w-6" />
          </div>
          {excerpts.length === 0 ? (
            <>
              <p className="font-zh text-sm font-semibold text-[var(--text-primary)]">
                还没有保存过摘录
              </p>
              <p className="font-zh mt-1 max-w-xs text-xs leading-relaxed text-[var(--text-secondary)]">
                把视频字幕、文章段落或歌词连同译文和生词一起存成摘录卡片，复习单词时随时回到原语境。
              </p>
              <button
                type="button"
                onClick={() => onCreateExcerpt(langFilter === 'all' ? undefined : langFilter)}
                className="mt-4 inline-flex h-10 items-center gap-1.5 rounded-xl bg-[var(--text-primary)] px-4 text-xs font-semibold text-[var(--bg-base)] active:scale-95"
              >
                <Plus className="h-4 w-4" />
                新建第一条摘录
              </button>
            </>
          ) : (
            <>
              <p className="font-zh text-sm font-semibold text-[var(--text-primary)]">
                没有匹配的摘录
              </p>
              <p className="font-zh mt-1 text-xs text-[var(--text-secondary)]">
                {langFilter !== 'all'
                  ? `当前仅筛选「${LANG_CONFIG[langFilter].zhName}」，可切换「全部」或调整搜索词`
                  : '尝试更换关键词或清除标签筛选'}
              </p>
              <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
                {(query || activeTagFilter) && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setTagFilter(null);
                    }}
                    className="h-9 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 text-xs font-semibold text-[var(--text-primary)] active:scale-95"
                  >
                    重置搜索与标签
                  </button>
                )}
                {langFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => handleSelectLang('all')}
                    className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 text-xs font-medium text-[var(--text-secondary)] active:scale-95"
                  >
                    查看全部语种
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-3.5">
          {filtered.map((ex) => {
            const cfg = LANG_CONFIG[ex.lang];
            const displayTitle = getExcerptDisplayTitle(ex);
            const wordCount = wordCountByExcerpt.get(ex.id) ?? 0;
            const grammarCount = ex.grammarNotes.length;

            return (
              <article
                key={ex.id}
                role="button"
                tabIndex={0}
                data-testid="excerpt-card"
                data-excerpt-id={ex.id}
                data-excerpt-lang={ex.lang}
                data-excerpt-pinned={ex.pinned ? 'true' : 'false'}
                onClick={() => onOpenExcerpt(ex)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpenExcerpt(ex);
                  }
                }}
                className={`group relative cursor-pointer overflow-hidden rounded-[22px] border p-4 pl-5 shadow-xs transition active:scale-[0.99] sm:p-5 sm:pl-6 ${
                  ex.pinned
                    ? 'border-amber-500/45 bg-amber-500/[0.045] hover:border-amber-400/70'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                }`}
              >
                {/* Left Language Semantic Rail */}
                <span
                  aria-hidden="true"
                  style={{ backgroundColor: cfg.accentVar }}
                  className="absolute inset-y-3.5 left-0 w-[3.5px] rounded-r-full opacity-85"
                />

                <div className="space-y-2.5">
                  {/* Top Meta Row: Lang Badge + Pin Marker + Source + Time + Quick Pin Action */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <LangBadge lang={ex.lang} variant="native" size="xs" />
                      {ex.pinned && (
                        <span
                          data-testid="excerpt-pinned-badge"
                          className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-500 dark:text-amber-400"
                        >
                          <Pin className="h-2.5 w-2.5 fill-current" />
                          置顶
                        </span>
                      )}
                      {ex.source && (
                        <span className="truncate rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                          {ex.source}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <time
                        dateTime={new Date(ex.createdAt).toISOString()}
                        className="font-mono-tech shrink-0 text-[11px] text-[var(--text-muted)]"
                      >
                        {formatExcerptDate(ex.createdAt, nowTick)}
                      </time>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onTogglePin(ex);
                        }}
                        aria-label={ex.pinned ? '取消置顶' : '置顶摘录'}
                        aria-pressed={Boolean(ex.pinned)}
                        title={ex.pinned ? '取消置顶' : '置顶摘录'}
                        data-testid="excerpt-card-pin-btn"
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition active:scale-90 ${
                          ex.pinned
                            ? 'border-amber-500/45 bg-amber-500/15 text-amber-500 dark:text-amber-400'
                            : 'border-transparent text-[var(--text-muted)] hover:border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Pin className={`h-3.5 w-3.5 ${ex.pinned ? 'fill-current' : ''}`} />
                      </button>
                    </div>
                  </div>

                  {/* Card Title (explicit title or first line of originalText) */}
                  <h2
                    lang={displayTitle.isFallback ? cfg.htmlLang : undefined}
                    className={`${
                      displayTitle.isFallback ? cfg.fontClass : 'font-zh'
                    } line-clamp-1 text-[16px] font-bold leading-snug tracking-tight text-[var(--text-primary)] sm:text-[17px]`}
                  >
                    {displayTitle.text}
                  </h2>

                  {/* Original Text Preview (2-3 lines, strictly clamped, never expanded inline) */}
                  <p
                    lang={cfg.htmlLang}
                    className={`${cfg.fontClass} line-clamp-3 whitespace-pre-line text-[14px] leading-relaxed text-[var(--text-primary)]/90`}
                  >
                    {ex.originalText}
                  </p>

                  {/* Translation Preview (1-2 lines, clamped) */}
                  {ex.translation && (
                    <p className="font-zh line-clamp-2 border-l-2 border-[var(--border-strong)] pl-2.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                      {ex.translation}
                    </p>
                  )}

                  {/* Tags Row */}
                  {ex.tags.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {ex.tags.slice(0, 5).map((tag) => (
                        <span
                          key={tag}
                          className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                        >
                          #{tag}
                        </span>
                      ))}
                      {ex.tags.length > 5 && (
                        <span className="font-mono-tech text-[11px] text-[var(--text-muted)]">
                          +{ex.tags.length - 5}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Footer Counts Row */}
                  <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11px]">
                    <div className="flex flex-wrap items-center gap-3">
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${
                          wordCount > 0
                            ? 'text-[var(--en-accent)]'
                            : 'text-[var(--text-muted)]'
                        }`}
                      >
                        <BookOpen className="h-3.5 w-3.5" />
                        <span className="font-mono-tech">{wordCount}</span> 关联词
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${
                          grammarCount > 0
                            ? 'text-amber-500 dark:text-amber-400'
                            : 'text-[var(--text-muted)]'
                        }`}
                      >
                        <NotebookPen className="h-3.5 w-3.5" />
                        <span className="font-mono-tech">{grammarCount}</span> 语法备注
                      </span>
                    </div>

                    <span className="inline-flex items-center gap-0.5 font-medium text-[var(--text-muted)] transition group-hover:text-[var(--text-primary)]">
                      查看全文
                      <ChevronRight className="h-3.5 w-3.5" />
                    </span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
