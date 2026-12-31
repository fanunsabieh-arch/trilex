import {
  AlertCircle,
  Check,
  ClipboardPaste,
  FileText,
  Flame,
  Inbox,
  Layers,
  Loader2,
  Settings2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { captureWord } from '../../db/database';
import {
  breakdownTextWithAi,
  type LookupResult,
  type TextBreakdownResult,
} from '../../services/dictionary';
import type { AppSettings, EnMeta, JaMeta, KoMeta, Lang, VocabItem } from '../../types/vocab';
import { detectDominantLang, parseImportedFile } from '../../utils/fileParser';
import { LANG_CONFIG, LANG_ORDER, normalizeTerm } from '../../utils/langUtils';
import { ClozeSentence } from '../shared/ClozeSentence';
import { LangBadge } from '../shared/LangBadge';
import { PitchAccentChart } from '../shared/PitchAccentChart';

interface AiImportSheetProps {
  initialLang: Lang;
  allItems: VocabItem[];
  settings: AppSettings;
  onClose: () => void;
  onOpenAiSettings: () => void;
  onNotify: (text: string, tone?: 'info' | 'success' | 'warning') => void;
  onDataChanged: () => void;
}

export function AiImportSheet({
  initialLang,
  allItems,
  settings,
  onClose,
  onOpenAiSettings,
  onNotify,
  onDataChanged,
}: AiImportSheetProps) {
  const [lang, setLang] = useState<Lang>(initialLang);
  const [text, setText] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [fileHint, setFileHint] = useState<string | null>(null);
  const [maxItems, setMaxItems] = useState<5 | 10>(5);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsConfig, setNeedsConfig] = useState(false);
  const [breakdown, setBreakdown] = useState<TextBreakdownResult | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const existingByNorm = useMemo(() => {
    const map = new Map<string, VocabItem>();
    for (const item of allItems) {
      map.set(`${item.lang}:${normalizeTerm(item.term, item.lang)}`, item);
    }
    return map;
  }, [allItems]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await parseImportedFile(file);
      if (!parsed.cleanedText.trim()) {
        onNotify('未在文件中读取到有效文字内容', 'warning');
        return;
      }
      setText(parsed.cleanedText);
      setSourceName(parsed.sourceName);
      if (parsed.detectedLang) setLang(parsed.detectedLang);
      setFileHint(
        parsed.truncated
          ? `已读取「${parsed.fileName}」（共 ${parsed.originalLineCount} 行，已截取前 3800 字；可手动挑选片段）`
          : `已清洗字幕/文档「${parsed.fileName}」（${parsed.originalLineCount} 行）`,
      );
      setBreakdown(null);
      setError(null);
    } catch {
      onNotify('文件读取失败，请确认是 UTF-8 编码的文本或字幕文件', 'warning');
    } finally {
      e.target.value = '';
    }
  };

  const handlePaste = async () => {
    if (!navigator.clipboard?.readText) {
      onNotify('请直接在下方输入框长按粘贴文本或实况文本', 'info');
      return;
    }
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      if (!clip) {
        onNotify('剪贴板为空', 'info');
        return;
      }
      setText(clip.slice(0, 3800));
      const det = detectDominantLang(clip);
      if (det) setLang(det);
      setFileHint('已从剪贴板粘贴文本');
      setBreakdown(null);
      setError(null);
    } catch {
      onNotify('iOS Safari 请轻点输入框后点击「粘贴」', 'info');
    }
  };

  const handleExtract = async () => {
    const clean = text.trim();
    if (!clean) {
      onNotify('请先选择文本/字幕文件，或粘贴一段日/英/韩原文', 'warning');
      return;
    }
    if (!settings.aiApiKey?.trim()) {
      setNeedsConfig(true);
      setError(null);
      return;
    }

    setNeedsConfig(false);
    setError(null);
    setLoading(true);
    try {
      const res = await breakdownTextWithAi(clean, lang, settings, {
        maxItems,
        sourceName: sourceName.trim() || '文档提取',
      });
      setBreakdown(res);
      setSelectedIds(new Set(res.items.map((i) => i.id)));
      if (res.items.length === 0) {
        onNotify('AI 未能从这段内容中提取到词条，可换一段试试', 'info');
      }
    } catch (err) {
      setError((err as Error).message || 'AI 提取失败，请检查网络或 API 配置');
    } finally {
      setLoading(false);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBatchSave = async (targetStatus: 'inbox' | 'active') => {
    if (!breakdown) return;
    const chosen = breakdown.items.filter((i) => selectedIds.has(i.id));
    if (chosen.length === 0) {
      onNotify('请至少勾选 1 个词条', 'warning');
      return;
    }

    setSaving(true);
    let newCount = 0;
    let dupCount = 0;
    try {
      for (const item of chosen) {
        const ex = item.examples[0];
        const res = await captureWord({
          lang: item.lang,
          term: item.term,
          meaning: item.meaning,
          status: targetStatus,
          meta: item.meta,
          pos: item.pos,
          context: ex
            ? { sentence: ex.sentence, translation: ex.translation, source: ex.source }
            : undefined,
          tags: sourceName.trim() ? [sourceName.trim()] : ['AI提取'],
        });
        if (res.wasDuplicate) dupCount += 1;
        else newCount += 1;
      }
      onDataChanged();
      const targetLabel = targetStatus === 'inbox' ? '收件箱' : '正式复习库';
      const summary =
        dupCount > 0
          ? `已新增 ${newCount} 词至${targetLabel}，另有 ${dupCount} 个已有词遭遇 +1`
          : `已成功将 ${newCount} 个词条收入${targetLabel}`;
      onNotify(summary, 'success');
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const selectedCount = breakdown
    ? breakdown.items.filter((i) => selectedIds.has(i.id)).length
    : 0;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/65 pt-safe backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="文档与字幕 AI 提取生词"
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-up flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[26px] border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl sm:rounded-3xl"
      >
        <div className="flex justify-center pt-2.5 pb-1 sm:hidden">
          <div className="h-1 w-10 rounded-full bg-[var(--border-strong)]" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-violet-400" />
            <h2 className="font-zh text-[15px] font-semibold text-[var(--text-primary)]">
              文档 / 字幕 / 文本 AI 提取生词
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] active:scale-95"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="scroll-touch flex-1 space-y-3.5 overflow-y-auto px-4 py-4">
          {/* File Upload + Clipboard Paste Buttons */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex h-11 items-center justify-center gap-1.5 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs font-semibold text-[var(--text-primary)] active:scale-95"
            >
              <Upload className="h-4 w-4 text-violet-400" />
              选择文档 / 字幕
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,.srt,.vtt,.lrc,.csv,text/plain,text/markdown,text/vtt"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={handlePaste}
              className="flex h-11 items-center justify-center gap-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] text-xs font-semibold text-[var(--text-primary)] active:scale-95"
            >
              <ClipboardPaste className="h-4 w-4 text-[var(--en-accent)]" />
              粘贴文本 / 实况文本
            </button>
          </div>

          <p className="px-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
            支持 <span className="font-mono-tech">.txt / .md / .srt / .vtt / .lrc / .csv</span> 自动去时间轴；iPhone 看截图/照片文字时可用相册「实况文本」复制后直接粘贴进来。
          </p>

          {fileHint && (
            <div className="flex items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
              <FileText className="h-3.5 w-3.5 shrink-0 text-violet-400" />
              <span className="truncate">{fileHint}</span>
            </div>
          )}

          {/* Textarea Preview/Editor */}
          <textarea
            rows={4}
            lang={LANG_CONFIG[lang].htmlLang}
            value={text}
            onChange={(e) => {
              const v = e.target.value;
              setText(v);
              if (v.trim().length > 6 && !breakdown) {
                const det = detectDominantLang(v);
                if (det) setLang(det);
              }
            }}
            placeholder="在此粘贴日剧台词、韩综字幕、英文文章段落，或点上方导入 .srt / .txt 文件..."
            className={`${LANG_CONFIG[lang].fontClass} w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3 text-sm leading-relaxed text-[var(--text-primary)] placeholder:font-zh placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none`}
          />

          {/* Lang + Count + Source Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 rounded-xl bg-[var(--bg-base)] p-1">
              {LANG_ORDER.map((l) => {
                const c = LANG_CONFIG[l];
                const active = lang === l;
                return (
                  <button
                    key={l}
                    type="button"
                    onClick={() => setLang(l)}
                    style={
                      active
                        ? { backgroundColor: c.softVar, borderColor: c.borderVar, color: c.accentVar }
                        : undefined
                    }
                    className={`h-7 rounded-lg border px-2.5 text-xs font-semibold ${
                      active ? '' : 'border-transparent text-[var(--text-muted)]'
                    }`}
                  >
                    {c.shortLabel}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={sourceName}
                onChange={(e) => setSourceName(e.target.value)}
                placeholder="来源备注(如 剧名)"
                className="w-28 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setMaxItems((n) => (n === 5 ? 10 : 5))}
                className="h-8 shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)]"
              >
                最多 {maxItems} 词
              </button>
            </div>
          </div>

          {/* Trigger AI Extraction */}
          <button
            type="button"
            disabled={loading || !text.trim()}
            onClick={handleExtract}
            className="flex h-11 w-full items-center justify-center gap-1.5 rounded-2xl border border-violet-400/50 bg-violet-500/20 text-sm font-semibold text-violet-200 transition active:scale-[0.985] disabled:opacity-45"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                AI 正在提炼核心生词与语境挖空...
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                {breakdown ? '重新提取生词' : 'AI 提取核心生词'}
              </>
            )}
          </button>

          {/* Config Needed Prompt */}
          {needsConfig && (
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-violet-500/35 bg-violet-500/10 px-3.5 py-3 text-xs">
              <span className="text-violet-200">请先填写 DeepSeek / OpenAI 兼容 API Key</span>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAiSettings();
                }}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-xl bg-violet-500 px-3 font-semibold text-white"
              >
                <Settings2 className="h-3.5 w-3.5" />
                去配置
              </button>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-2xl border border-rose-500/35 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Extracted Results Preview */}
          {breakdown && (
            <div className="animate-fade-in space-y-3 pt-1">
              {(breakdown.translation || breakdown.grammarNote) && (
                <div className="space-y-1 rounded-2xl border border-violet-500/30 bg-violet-500/[0.07] p-3.5 text-xs">
                  {breakdown.translation && (
                    <p className="font-zh leading-relaxed font-medium text-[var(--text-primary)]">
                      {breakdown.translation}
                    </p>
                  )}
                  {breakdown.grammarNote && (
                    <p className="font-zh leading-relaxed text-[var(--text-secondary)]">
                      💡 {breakdown.grammarNote}
                    </p>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between px-0.5 text-xs text-[var(--text-secondary)]">
                <span>
                  提取到 {breakdown.items.length} 个核心表达（已选 {selectedCount}）
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds((prev) =>
                      prev.size === breakdown.items.length
                        ? new Set()
                        : new Set(breakdown.items.map((i) => i.id)),
                    )
                  }
                  className="text-[11px] font-medium text-violet-300"
                >
                  {selectedCount === breakdown.items.length ? '取消全选' : '全选'}
                </button>
              </div>

              <div className="space-y-2.5">
                {breakdown.items.map((item: LookupResult) => {
                  const checked = selectedIds.has(item.id);
                  const rc = LANG_CONFIG[item.lang];
                  const dup = existingByNorm.get(
                    `${item.lang}:${normalizeTerm(item.term, item.lang)}`,
                  );
                  const ex = item.examples[0];

                  return (
                    <div
                      key={item.id}
                      onClick={() => toggleSelect(item.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          toggleSelect(item.id);
                        }
                      }}
                      className={`cursor-pointer rounded-2xl border p-3.5 transition ${
                        checked
                          ? 'border-violet-400/45 bg-[var(--bg-base)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-base)]/40 opacity-55'
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        <div
                          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                            checked
                              ? 'border-violet-400 bg-violet-500 text-white'
                              : 'border-[var(--border-strong)] bg-transparent'
                          }`}
                        >
                          {checked && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
                        </div>

                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <LangBadge lang={item.lang} size="xs" />
                            <span
                              lang={rc.htmlLang}
                              className={`${rc.fontClass} text-base font-bold text-[var(--text-primary)]`}
                            >
                              {item.term}
                            </span>
                            {item.lang === 'en' && (item.meta as EnMeta).phonetic && (
                              <span className="font-mono-tech text-[11px] text-[var(--text-muted)]">
                                {(item.meta as EnMeta).phonetic}
                              </span>
                            )}
                            {item.lang === 'ko' && (item.meta as KoMeta).actualPronunciation && (
                              <span lang="ko" className="font-ko text-xs text-[var(--ko-accent)]">
                                {(item.meta as KoMeta).actualPronunciation}
                              </span>
                            )}
                            {item.lang === 'ko' && (item.meta as KoMeta).hanja && (
                              <span className="font-hanja text-xs text-[var(--text-secondary)]">
                                {(item.meta as KoMeta).hanja}
                              </span>
                            )}
                            {dup && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">
                                <Flame className="h-2.5 w-2.5" />
                                已有 · 将遭遇+1
                              </span>
                            )}
                          </div>

                          {item.lang === 'ja' && (item.meta as JaMeta).reading && (
                            <PitchAccentChart
                              reading={(item.meta as JaMeta).reading}
                              pitchAccent={(item.meta as JaMeta).pitchAccent}
                              compact
                            />
                          )}

                          <p className="font-zh text-sm font-medium text-[var(--text-primary)]">
                            {item.meaning}
                          </p>

                          {ex && (
                            <div className="rounded-xl bg-[var(--bg-surface)]/90 px-2.5 py-2">
                              <ClozeSentence
                                sentence={ex.sentence}
                                item={{ term: item.term, lang: item.lang, meta: item.meta }}
                                translation={ex.translation}
                                showTranslation
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Sticky Footer Save Actions when results exist */}
        {breakdown && breakdown.items.length > 0 && (
          <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 pt-3 pb-safe">
            <div className="grid grid-cols-2 gap-2 pb-3">
              <button
                type="button"
                disabled={saving || selectedCount === 0}
                onClick={() => handleBatchSave('inbox')}
                className="flex h-11 items-center justify-center gap-1.5 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs font-semibold text-[var(--text-primary)] active:scale-95 disabled:opacity-45"
              >
                <Inbox className="h-4 w-4" />
                收入收件箱 ({selectedCount})
              </button>
              <button
                type="button"
                disabled={saving || selectedCount === 0}
                onClick={() => handleBatchSave('active')}
                style={{ backgroundColor: LANG_CONFIG[lang].accentVar }}
                className="flex h-11 items-center justify-center gap-1.5 rounded-2xl text-xs font-semibold text-white shadow-md active:scale-95 disabled:opacity-45"
              >
                <Layers className="h-4 w-4" />
                直接加入复习 ({selectedCount})
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
