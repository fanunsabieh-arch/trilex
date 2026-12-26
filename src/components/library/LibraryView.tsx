import { Flame, Link2, Search, SlidersHorizontal, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { formatDueRelative, isCardDue } from '../../services/fsrsService';
import type { EnMeta, JaMeta, KoMeta, Lang, VocabItem, WordStatus } from '../../types/vocab';
import { formatPitchBadge, LANG_CONFIG, LANG_ORDER } from '../../utils/langUtils';
import { LangBadge } from '../shared/LangBadge';
import { SpeakButton } from '../shared/SpeakButton';

interface LibraryViewProps {
  allItems: VocabItem[];
  nowTick: number;
  speechRate: number;
  onOpenDetail: (item: VocabItem) => void;
  onNotify: (text: string, tone?: 'info' | 'success' | 'warning') => void;
}

const STATUS_LABELS: Record<'all' | WordStatus, string> = {
  all: '全部状态',
  active: '正式库',
  inbox: '收件箱',
  archived: '已斩词',
};

export function LibraryView({
  allItems,
  nowTick,
  speechRate,
  onOpenDetail,
  onNotify,
}: LibraryViewProps) {
  const [query, setQuery] = useState('');
  const [langFilter, setLangFilter] = useState<'all' | Lang>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | WordStatus>('all');
  const [linkedOnly, setLinkedOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'updated' | 'encounter' | 'stability'>('updated');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = allItems.filter((item) => {
      if (langFilter !== 'all' && item.lang !== langFilter) return false;
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (linkedOnly && item.linkedIds.length === 0) return false;

      if (!q) return true;
      if (item.term.toLowerCase().includes(q)) return true;
      if (item.meaning.toLowerCase().includes(q)) return true;
      if (item.tags.some((t) => t.toLowerCase().includes(q))) return true;
      if (item.contexts.some((c) => c.sentence.toLowerCase().includes(q))) return true;

      if (item.lang === 'ja') {
        const m = item.meta as JaMeta;
        if (m.reading?.toLowerCase().includes(q) || m.kanji?.toLowerCase().includes(q)) return true;
      } else if (item.lang === 'en') {
        const m = item.meta as EnMeta;
        if (
          m.phonetic?.toLowerCase().includes(q) ||
          m.collocations.some((c) => c.toLowerCase().includes(q))
        ) {
          return true;
        }
      } else {
        const m = item.meta as KoMeta;
        if (
          m.hanja?.toLowerCase().includes(q) ||
          m.actualPronunciation?.toLowerCase().includes(q) ||
          m.baseForm?.toLowerCase().includes(q)
        ) {
          return true;
        }
      }
      return false;
    });

    return list.sort((a, b) => {
      if (sortBy === 'encounter') return b.encounterCount - a.encounterCount || b.updatedAt - a.updatedAt;
      if (sortBy === 'stability') return b.fsrs.stability - a.fsrs.stability;
      return b.updatedAt - a.updatedAt;
    });
  }, [allItems, query, langFilter, statusFilter, linkedOnly, sortBy]);

  const now = nowTick;

  const cycleSort = () => {
    setSortBy((s) => (s === 'updated' ? 'encounter' : s === 'encounter' ? 'stability' : 'updated'));
  };

  return (
    <div className="space-y-3.5">
      {/* Sticky Search Bar */}
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索日/英/韩词条、假名、汉字词、搭配或标签..."
          className="font-zh w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2.5 pr-9 pl-10 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            aria-label="清除搜索"
            className="absolute top-1/2 right-3 -translate-y-1/2 rounded-full p-1 text-[var(--text-muted)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Language & Status Filters */}
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {(['all', ...LANG_ORDER] as const).map((l) => {
            const active = langFilter === l;
            const cfg = l === 'all' ? null : LANG_CONFIG[l];
            return (
              <button
                key={l}
                type="button"
                onClick={() => setLangFilter(l)}
                style={
                  active && cfg
                    ? { borderColor: cfg.borderVar, backgroundColor: cfg.softVar, color: cfg.accentVar }
                    : undefined
                }
                className={`h-8 shrink-0 rounded-full border px-3 text-xs font-medium transition ${
                  active
                    ? cfg
                      ? ''
                      : 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                }`}
              >
                {l === 'all' ? `全部 ${allItems.length}` : `${cfg!.nativeName}`}
              </button>
            );
          })}

          <div className="mx-0.5 h-4 w-px shrink-0 bg-[var(--border-subtle)]" />

          <button
            type="button"
            onClick={() => setLinkedOnly((v) => !v)}
            className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-3 text-xs font-medium transition ${
              linkedOnly
                ? 'border-[var(--en-border)] bg-[var(--en-soft)] text-[var(--en-accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
            }`}
          >
            <Link2 className="h-3 w-3" />
            有同源关联
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
            {(['all', 'active', 'inbox', 'archived'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                  statusFilter === st
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                }`}
              >
                {STATUS_LABELS[st]}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={cycleSort}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
          >
            <SlidersHorizontal className="h-3 w-3" />
            {sortBy === 'updated' ? '最近更新' : sortBy === 'encounter' ? '遭遇最多' : '记忆稳定度'}
          </button>
        </div>
      </div>

      {/* Results Count */}
      <div className="flex items-center justify-between px-0.5 text-[11px] text-[var(--text-muted)]">
        <span>共 {filtered.length} 个词条</span>
      </div>

      {/* Word Cards */}
      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-12 text-center">
          <p className="font-zh text-sm text-[var(--text-secondary)]">没有匹配的词条</p>
          <p className="font-zh mt-1 text-xs text-[var(--text-muted)]">
            尝试切换筛选条件或搜索关键词
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((item) => {
            const cfg = LANG_CONFIG[item.lang];
            const due = isCardDue(item, now);

            return (
              <div
                key={item.id}
                onClick={() => onOpenDetail(item)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpenDetail(item);
                  }
                }}
                className="group relative flex cursor-pointer items-center justify-between gap-3 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-3 pr-3 pl-4 transition active:scale-[0.99] hover:border-[var(--border-strong)]"
              >
                {/* Left semantic accent rail */}
                <span
                  style={{ backgroundColor: cfg.accentVar }}
                  className="absolute inset-y-2.5 left-0 w-[3px] rounded-r-full opacity-80"
                />

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span
                      lang={cfg.htmlLang}
                      className={`${cfg.fontClass} text-[17px] font-bold text-[var(--text-primary)]`}
                    >
                      {item.term}
                    </span>

                    {/* Language-differentiated secondary metadata */}
                    {item.lang === 'ja' && (() => {
                      const m = item.meta as JaMeta;
                      return (
                        <span className="inline-flex items-center gap-1 text-xs text-[var(--text-secondary)]">
                          {m.reading && m.reading !== item.term && (
                            <span lang="ja" className="font-ja">
                              {m.reading}
                            </span>
                          )}
                          {m.pitchAccent && (
                            <span className="font-mono-tech text-[11px] font-semibold text-[var(--ja-accent)]">
                              {formatPitchBadge(m.pitchAccent)}
                            </span>
                          )}
                        </span>
                      );
                    })()}

                    {item.lang === 'en' && (item.meta as EnMeta).phonetic && (
                      <span className="font-mono-tech text-xs text-[var(--text-muted)]">
                        {(item.meta as EnMeta).phonetic}
                      </span>
                    )}

                    {item.lang === 'ko' && (() => {
                      const m = item.meta as KoMeta;
                      return (
                        <span className="inline-flex items-center gap-1.5 text-xs">
                          {m.actualPronunciation && (
                            <span lang="ko" className="font-ko text-[var(--ko-accent)]">
                              {m.actualPronunciation}
                            </span>
                          )}
                          {m.hanja && (
                            <span className="font-hanja text-[var(--text-muted)]">{m.hanja}</span>
                          )}
                        </span>
                      );
                    })()}
                  </div>

                  <p className="font-zh truncate text-[13px] text-[var(--text-secondary)]">
                    {item.meaning || '（待补充释义）'}
                  </p>

                  {/* Metadata Badges Row */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                    <LangBadge lang={item.lang} size="xs" />

                    {item.status === 'inbox' && (
                      <span className="rounded bg-amber-500/12 px-1.5 py-0.5 font-medium text-amber-400">
                        收件箱
                      </span>
                    )}
                    {item.status === 'archived' && (
                      <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 font-medium text-emerald-400">
                        已斩词
                      </span>
                    )}
                    {item.status === 'active' && (
                      <span
                        className={`font-mono-tech rounded px-1.5 py-0.5 ${
                          due
                            ? 'bg-rose-500/12 font-medium text-rose-400'
                            : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                        }`}
                      >
                        {due ? '待复习' : formatDueRelative(item.fsrs.due, now)}
                      </span>
                    )}

                    {item.encounterCount > 1 && (
                      <span className="font-mono-tech inline-flex items-center gap-0.5 text-amber-400/90">
                        <Flame className="h-3 w-3" />×{item.encounterCount}
                      </span>
                    )}

                    {item.linkedIds.length > 0 && (
                      <span className="inline-flex items-center gap-0.5 text-[var(--en-accent)]">
                        <Link2 className="h-3 w-3" />
                        {item.linkedIds.length}
                      </span>
                    )}
                  </div>
                </div>

                <SpeakButton
                  text={item.term}
                  lang={item.lang}
                  rate={speechRate}
                  size="sm"
                  onWarning={(m) => onNotify(m, 'warning')}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
