import {
  Archive,
  ArrowUpRight,
  CheckCheck,
  Flame,
  Inbox,
  Link2,
  Pencil,
  Plus,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { promoteAllInbox, setVocabStatus } from '../../db/database';
import type { EnMeta, JaMeta, KoMeta, Lang, VocabItem } from '../../types/vocab';
import { LANG_CONFIG, LANG_ORDER } from '../../utils/langUtils';
import { LangBadge } from '../shared/LangBadge';
import { SpeakButton } from '../shared/SpeakButton';

interface InboxViewProps {
  allItems: VocabItem[];
  speechRate: number;
  onEditItem: (item: VocabItem) => void;
  onOpenDetail: (item: VocabItem) => void;
  onQuickCapture: (lang?: Lang) => void;
  onNotify: (text: string, tone?: 'info' | 'success' | 'warning') => void;
}

export function InboxView({
  allItems,
  speechRate,
  onEditItem,
  onOpenDetail,
  onQuickCapture,
  onNotify,
}: InboxViewProps) {
  const [langFilter, setLangFilter] = useState<'all' | Lang>('all');
  const [sortBy, setSortBy] = useState<'encounter' | 'newest'>('encounter');

  const inboxItems = useMemo(() => {
    return allItems
      .filter((i) => i.status === 'inbox' && (langFilter === 'all' || i.lang === langFilter))
      .sort((a, b) => {
        if (sortBy === 'encounter') {
          if (b.encounterCount !== a.encounterCount) return b.encounterCount - a.encounterCount;
        }
        return b.updatedAt - a.updatedAt;
      });
  }, [allItems, langFilter, sortBy]);

  const countsByLang = useMemo(() => {
    const c: Record<'all' | Lang, number> = { all: 0, ja: 0, en: 0, ko: 0 };
    for (const item of allItems) {
      if (item.status === 'inbox') {
        c.all += 1;
        c[item.lang] += 1;
      }
    }
    return c;
  }, [allItems]);

  const handlePromote = async (item: VocabItem) => {
    await setVocabStatus(item.id, 'active');
    onNotify(`「${item.term}」已转入${LANG_CONFIG[item.lang].zhName}正式复习库`, 'success');
  };

  const handleArchive = async (item: VocabItem) => {
    await setVocabStatus(item.id, 'archived');
    onNotify(`已斩词归档「${item.term}」`, 'info');
  };

  const handlePromoteAll = async () => {
    const count = await promoteAllInbox(langFilter === 'all' ? undefined : langFilter);
    if (count > 0) {
      onNotify(`已将 ${count} 个词条全部转入正式复习库`, 'success');
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="font-zh text-lg font-bold text-[var(--text-primary)]">收件箱</h1>
          <p className="font-zh text-xs text-[var(--text-secondary)]">
            高频遭遇词自动置顶，随时整理转入正式复习库
          </p>
        </div>
        {inboxItems.length > 0 && (
          <button
            type="button"
            onClick={handlePromoteAll}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-primary)] active:scale-95"
          >
            <CheckCheck className="h-3.5 w-3.5 text-emerald-400" />
            全部入库
          </button>
        )}
      </div>

      {/* Filters & Sort */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {(['all', ...LANG_ORDER] as const).map((l) => {
            const active = langFilter === l;
            return (
              <button
                key={l}
                type="button"
                onClick={() => setLangFilter(l)}
                className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-3 text-xs font-medium transition ${
                  active
                    ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                }`}
              >
                <span>{l === 'all' ? '全部' : LANG_CONFIG[l].zhName}</span>
                <span className="font-mono-tech text-[11px] opacity-75">{countsByLang[l]}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setSortBy((s) => (s === 'encounter' ? 'newest' : 'encounter'))}
          className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)]"
        >
          排序：{sortBy === 'encounter' ? '遭遇次数优先' : '最新录入'}
        </button>
      </div>

      {/* Inbox List */}
      {inboxItems.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-14 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
            <Inbox className="h-6 w-6" />
          </div>
          <p className="font-zh text-sm font-semibold text-[var(--text-primary)]">收件箱已清空</p>
          <p className="font-zh mt-1 max-w-xs text-xs text-[var(--text-secondary)]">
            日常看视频、刷推文或读文章遇到生词时，点底部「+」2 秒随手丢进收件箱。
          </p>
          <button
            type="button"
            onClick={() => onQuickCapture(langFilter === 'all' ? undefined : langFilter)}
            className="mt-4 inline-flex h-10 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 text-xs font-semibold text-[var(--text-primary)] active:scale-95"
          >
            <Plus className="h-4 w-4" />
            快速录入生词
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {inboxItems.map((item) => {
            const cfg = LANG_CONFIG[item.lang];
            const subHint =
              item.lang === 'ja'
                ? (item.meta as JaMeta).reading
                : item.lang === 'en'
                  ? (item.meta as EnMeta).phonetic
                  : (item.meta as KoMeta).actualPronunciation || (item.meta as KoMeta).hanja;

            return (
              <div
                key={item.id}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 transition hover:border-[var(--border-strong)]"
              >
                <div className="flex items-start justify-between gap-2.5">
                  <button
                    type="button"
                    onClick={() => onOpenDetail(item)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <LangBadge lang={item.lang} size="xs" />
                      <span
                        lang={cfg.htmlLang}
                        className={`${cfg.fontClass} text-lg font-bold text-[var(--text-primary)]`}
                      >
                        {item.term}
                      </span>
                      {subHint && subHint !== item.term && (
                        <span
                          lang={cfg.htmlLang}
                          className={`${cfg.fontClass} text-xs text-[var(--text-secondary)]`}
                        >
                          {subHint}
                        </span>
                      )}
                      {item.encounterCount > 1 && (
                        <span className="font-mono-tech inline-flex items-center gap-0.5 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-400">
                          <Flame className="h-3 w-3" />×{item.encounterCount}
                        </span>
                      )}
                      {item.linkedIds.length > 0 && (
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                          <Link2 className="h-3 w-3" />
                          {item.linkedIds.length}
                        </span>
                      )}
                    </div>

                    <p
                      className={`font-zh mt-1 text-sm ${
                        item.meaning ? 'text-[var(--text-secondary)]' : 'italic text-amber-400/90'
                      }`}
                    >
                      {item.meaning || '待补充释义'}
                    </p>

                    {item.contexts[0] && (
                      <p
                        lang={cfg.htmlLang}
                        className={`${cfg.fontClass} mt-1.5 line-clamp-1 text-xs text-[var(--text-muted)]`}
                      >
                        {item.contexts[0].sentence.replace(/\{\{(.+?)\}\}/g, '$1')}
                      </p>
                    )}
                  </button>

                  <SpeakButton
                    text={item.term}
                    lang={item.lang}
                    rate={speechRate}
                    size="sm"
                    onWarning={(m) => onNotify(m, 'warning')}
                  />
                </div>

                {/* One-thumb triage actions */}
                <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                  <button
                    type="button"
                    onClick={() => handlePromote(item)}
                    style={{
                      color: cfg.accentVar,
                      backgroundColor: cfg.softVar,
                      borderColor: cfg.borderVar,
                    }}
                    className="flex h-9 items-center justify-center gap-1 rounded-xl border text-xs font-semibold active:scale-95"
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" />
                    转入复习
                  </button>
                  <button
                    type="button"
                    onClick={() => onEditItem(item)}
                    className="flex h-9 items-center justify-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] active:scale-95"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    完善细节
                  </button>
                  <button
                    type="button"
                    onClick={() => handleArchive(item)}
                    className="flex h-9 items-center justify-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-transparent text-xs font-medium text-[var(--text-muted)] active:scale-95 hover:text-[var(--text-secondary)]"
                  >
                    <Archive className="h-3.5 w-3.5" />
                    斩词归档
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
