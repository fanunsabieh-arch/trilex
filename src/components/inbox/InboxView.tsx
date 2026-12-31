import {
  Archive,
  ArrowUpRight,
  CheckCheck,
  FileText,
  Flame,
  Inbox,
  Link2,
  Loader2,
  Pencil,
  Plus,
  Sparkles,
  Square,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { createId, promoteAllInbox, setVocabStatus, updateVocabItem } from '../../db/database';
import { enrichVocabItemWithAi, needsAiEnrichment } from '../../services/dictionary';
import type { AppSettings, EnMeta, JaMeta, KoMeta, Lang, VocabItem } from '../../types/vocab';
import { LANG_CONFIG, LANG_ORDER } from '../../utils/langUtils';
import { LangBadge } from '../shared/LangBadge';
import { SpeakButton } from '../shared/SpeakButton';
import { AiImportSheet } from './AiImportSheet';

interface InboxViewProps {
  allItems: VocabItem[];
  settings: AppSettings;
  onEditItem: (item: VocabItem) => void;
  onOpenDetail: (item: VocabItem) => void;
  onQuickCapture: (lang?: Lang) => void;
  onOpenAiSettings: () => void;
  onDataChanged: () => void;
  onNotify: (text: string, tone?: 'info' | 'success' | 'warning') => void;
}

export function InboxView({
  allItems,
  settings,
  onEditItem,
  onOpenDetail,
  onQuickCapture,
  onOpenAiSettings,
  onDataChanged,
  onNotify,
}: InboxViewProps) {
  const [langFilter, setLangFilter] = useState<'all' | Lang>('all');
  const [sortBy, setSortBy] = useState<'encounter' | 'newest'>('encounter');
  const [importOpen, setImportOpen] = useState(false);

  // Batch AI enrichment state
  const [enrichProgress, setEnrichProgress] = useState<{
    running: boolean;
    done: number;
    total: number;
    currentTerm: string;
  } | null>(null);
  const [singleEnrichingId, setSingleEnrichingId] = useState<string | null>(null);
  const cancelBatchRef = useRef(false);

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

  const incompleteItems = useMemo(
    () => inboxItems.filter((item) => needsAiEnrichment(item)),
    [inboxItems],
  );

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

  const applyAiEnrichToItem = async (item: VocabItem) => {
    const patch = await enrichVocabItemWithAi(item, settings);
    const nextContexts = patch.newContext
      ? [
          {
            id: createId('ctx'),
            sentence: patch.newContext.sentence,
            translation: patch.newContext.translation,
            source: patch.newContext.source,
            addedAt: Date.now(),
          },
          ...item.contexts,
        ]
      : item.contexts;

    await updateVocabItem(item.id, {
      meaning: patch.meaning,
      meta: patch.meta,
      ...(patch.pos && patch.pos.length > 0 ? { pos: patch.pos } : {}),
      contexts: nextContexts,
    });
  };

  const handleSingleEnrich = async (item: VocabItem) => {
    if (!settings.aiApiKey?.trim()) {
      onNotify('请先在设置页填入 DeepSeek / OpenAI 兼容 API Key', 'warning');
      onOpenAiSettings();
      return;
    }
    setSingleEnrichingId(item.id);
    try {
      await applyAiEnrichToItem(item);
      onDataChanged();
      onNotify(`已用 AI 补全「${item.term}」的专属字段与例句`, 'success');
    } catch (err) {
      onNotify(`AI 补全失败：${(err as Error).message}`, 'warning');
    } finally {
      setSingleEnrichingId(null);
    }
  };

  const handleBatchEnrich = async () => {
    if (!settings.aiApiKey?.trim()) {
      onNotify('请先在设置页填入 DeepSeek / OpenAI 兼容 API Key', 'warning');
      onOpenAiSettings();
      return;
    }

    const targets = incompleteItems.length > 0 ? incompleteItems : inboxItems;
    if (targets.length === 0) return;

    cancelBatchRef.current = false;
    setEnrichProgress({
      running: true,
      done: 0,
      total: targets.length,
      currentTerm: targets[0].term,
    });

    let successCount = 0;
    let failCount = 0;

    for (let i = 0; i < targets.length; i++) {
      if (cancelBatchRef.current) break;
      const item = targets[i];
      setEnrichProgress({
        running: true,
        done: i,
        total: targets.length,
        currentTerm: item.term,
      });

      try {
        await applyAiEnrichToItem(item);
        successCount += 1;
        onDataChanged();
      } catch {
        failCount += 1;
      }
    }

    const stopped = cancelBatchRef.current;
    setEnrichProgress(null);

    if (stopped) {
      onNotify(`已停止批量完善（已完成 ${successCount} 词）`, 'info');
    } else if (failCount > 0) {
      onNotify(`AI 完善完成：成功 ${successCount} 词，失败 ${failCount} 词`, 'warning');
    } else {
      onNotify(`已用 AI 批量完善 ${successCount} 个收件箱词条`, 'success');
    }
  };

  const handlePromote = async (item: VocabItem) => {
    await setVocabStatus(item.id, 'active');
    onDataChanged();
    onNotify(`「${item.term}」已转入${LANG_CONFIG[item.lang].zhName}正式复习库`, 'success');
  };

  const handleArchive = async (item: VocabItem) => {
    await setVocabStatus(item.id, 'archived');
    onDataChanged();
    onNotify(`已斩词归档「${item.term}」`, 'info');
  };

  const handlePromoteAll = async () => {
    const count = await promoteAllInbox(langFilter === 'all' ? undefined : langFilter);
    if (count > 0) {
      onDataChanged();
      onNotify(`已将 ${count} 个词条全部转入正式复习库`, 'success');
    }
  };

  const batchCount = incompleteItems.length > 0 ? incompleteItems.length : inboxItems.length;

  return (
    <div className="space-y-3.5">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="font-zh text-lg font-bold text-[var(--text-primary)]">收件箱</h1>
          <p className="font-zh text-xs text-[var(--text-secondary)]">
            高频遭遇词置顶，支持 AI 一键批量补全或导入字幕/文档提取
          </p>
        </div>
        {inboxItems.length > 0 && (
          <button
            type="button"
            onClick={handlePromoteAll}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-primary)] active:scale-95"
          >
            <CheckCheck className="h-3.5 w-3.5 text-emerald-400" />
            全部入库
          </button>
        )}
      </div>

      {/* AI Power Tools Strip: Batch Enrich + Subtitle/Doc Import */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={Boolean(enrichProgress?.running) || inboxItems.length === 0}
          onClick={handleBatchEnrich}
          className="flex h-10 items-center justify-center gap-1.5 rounded-2xl border border-violet-400/40 bg-violet-500/12 px-3 text-xs font-semibold text-violet-300 transition active:scale-[0.98] disabled:opacity-45"
        >
          {enrichProgress?.running ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Sparkles className="h-3.5 w-3.5" />
          )}
          <span className="truncate">
            {incompleteItems.length > 0
              ? `AI 批量完善 (${incompleteItems.length})`
              : `AI 补全收件箱 (${batchCount})`}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setImportOpen(true)}
          className="flex h-10 items-center justify-center gap-1.5 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-primary)] transition active:scale-[0.98]"
        >
          <FileText className="h-3.5 w-3.5 text-[var(--en-accent)]" />
          <span className="truncate">导入文档 / 字幕提取</span>
        </button>
      </div>

      {/* Live AI Batch Progress Bar */}
      {enrichProgress?.running && (
        <div className="animate-fade-in space-y-2 rounded-2xl border border-violet-400/40 bg-violet-500/10 p-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-1.5 font-medium text-violet-200">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              正在完善 ({enrichProgress.done + 1}/{enrichProgress.total})：{enrichProgress.currentTerm}
            </span>
            <button
              type="button"
              onClick={() => {
                cancelBatchRef.current = true;
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-black/25 px-2 py-1 text-[11px] font-medium text-rose-300"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              停止
            </button>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/25">
            <div
              className="h-full rounded-full bg-violet-400 transition-all duration-300"
              style={{
                width: `${Math.max(8, Math.round((enrichProgress.done / enrichProgress.total) * 100))}%`,
              }}
            />
          </div>
        </div>
      )}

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
        <div className="flex flex-col items-center justify-center rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-12 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
            <Inbox className="h-6 w-6" />
          </div>
          <p className="font-zh text-sm font-semibold text-[var(--text-primary)]">收件箱已清空</p>
          <p className="font-zh mt-1 max-w-xs text-xs text-[var(--text-secondary)]">
            日常看剧、刷推或读文章遇到生词时，点顶部搜索框随手查词入库，或直接导入字幕/文档让 AI 批量提炼。
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => onQuickCapture(langFilter === 'all' ? undefined : langFilter)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 text-xs font-semibold text-[var(--text-primary)] active:scale-95"
            >
              <Plus className="h-4 w-4" />
              查词 / 录入生词
            </button>
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-violet-400/40 bg-violet-500/12 px-4 text-xs font-semibold text-violet-300 active:scale-95"
            >
              <FileText className="h-4 w-4" />
              导入字幕 / 文本
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          {inboxItems.map((item) => {
            const cfg = LANG_CONFIG[item.lang];
            const needsEnrich = needsAiEnrichment(item);
            const isEnriching = singleEnrichingId === item.id;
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

                  <div className="flex shrink-0 items-center gap-1.5">
                    {needsEnrich && (
                      <button
                        type="button"
                        disabled={isEnriching || Boolean(enrichProgress?.running)}
                        onClick={() => handleSingleEnrich(item)}
                        title="AI 补全此词"
                        className="inline-flex h-8 items-center gap-1 rounded-full border border-violet-400/35 bg-violet-500/12 px-2.5 text-[11px] font-semibold text-violet-300 active:scale-95 disabled:opacity-50"
                      >
                        {isEnriching ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Sparkles className="h-3 w-3" />
                        )}
                        AI补全
                      </button>
                    )}
                    <SpeakButton
                      text={item.term}
                      lang={item.lang}
                      rate={settings.speechRate}
                      size="sm"
                      onWarning={(m) => onNotify(m, 'warning')}
                    />
                  </div>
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

      {/* Document / Subtitle / Text AI Import Sheet */}
      {importOpen && (
        <AiImportSheet
          initialLang={langFilter === 'all' ? 'ja' : langFilter}
          allItems={allItems}
          settings={settings}
          onClose={() => setImportOpen(false)}
          onOpenAiSettings={onOpenAiSettings}
          onNotify={onNotify}
          onDataChanged={onDataChanged}
        />
      )}
    </div>
  );
}
