import {
  AlignLeft,
  ArrowLeft,
  BookOpen,
  Check,
  Columns2,
  NotebookPen,
  Pencil,
  Pin,
  Plus,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  addGrammarNoteToExcerpt,
  deleteGrammarNoteFromExcerpt,
  updateGrammarNoteInExcerpt,
} from '../../db/database';
import type { ExcerptItem, GrammarNote, VocabItem } from '../../types/vocab';
import {
  buildBilingualAlignment,
  formatExcerptDate,
  getExcerptDisplayTitle,
} from '../../utils/excerptUtils';
import { LANG_CONFIG } from '../../utils/langUtils';
import { LangBadge } from '../shared/LangBadge';
import { SpeakButton } from '../shared/SpeakButton';

interface ExcerptDetailSheetProps {
  excerpt: ExcerptItem | null;
  linkedWords: VocabItem[];
  speechRate: number;
  canGoBack: boolean;
  onGoBack: () => void;
  onClose: () => void;
  onEdit: (excerpt: ExcerptItem) => void;
  onTogglePin: (excerpt: ExcerptItem) => void;
  onDelete: (excerpt: ExcerptItem) => void;
  onOpenWord: (word: VocabItem) => void;
  onDataChanged: () => void;
  onNotify: (text: string, tone?: 'info' | 'success' | 'warning') => void;
}

export function ExcerptDetailSheet({
  excerpt,
  linkedWords,
  speechRate,
  canGoBack,
  onGoBack,
  onClose,
  onEdit,
  onTogglePin,
  onDelete,
  onOpenWord,
  onDataChanged,
  onNotify,
}: ExcerptDetailSheetProps) {
  const [preferSplitBlocks, setPreferSplitBlocks] = useState(false);

  // New grammar note form state
  const [newPoint, setNewPoint] = useState('');
  const [newExplanation, setNewExplanation] = useState('');
  const [addingNote, setAddingNote] = useState(false);

  // Inline editing state for an existing grammar note
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editPoint, setEditPoint] = useState('');
  const [editExplanation, setEditExplanation] = useState('');
  const [savingNoteId, setSavingNoteId] = useState<string | null>(null);

  const alignment = useMemo(() => {
    if (!excerpt) return { alignable: false, rows: [] };
    return buildBilingualAlignment(excerpt.originalText, excerpt.translation);
  }, [excerpt]);

  if (!excerpt) return null;

  const cfg = LANG_CONFIG[excerpt.lang];
  const displayTitle = getExcerptDisplayTitle(excerpt);
  const showLineByLine = alignment.alignable && !preferSplitBlocks;

  const handleAddGrammarNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const p = newPoint.trim();
    const ex = newExplanation.trim();
    if (!p) {
      onNotify('请先输入语法点或短语', 'warning');
      return;
    }
    setAddingNote(true);
    try {
      await addGrammarNoteToExcerpt(excerpt.id, p, ex);
      setNewPoint('');
      setNewExplanation('');
      onDataChanged();
      onNotify('已添加语法 / 短语备注', 'success');
    } finally {
      setAddingNote(false);
    }
  };

  const startEditNote = (note: GrammarNote) => {
    setEditingNoteId(note.id);
    setEditPoint(note.point);
    setEditExplanation(note.explanation);
  };

  const handleSaveEditNote = async (noteId: string) => {
    const p = editPoint.trim();
    const ex = editExplanation.trim();
    if (!p) {
      onNotify('语法点或短语不能为空', 'warning');
      return;
    }
    setSavingNoteId(noteId);
    try {
      await updateGrammarNoteInExcerpt(excerpt.id, noteId, p, ex);
      setEditingNoteId(null);
      onDataChanged();
      onNotify('已更新语法备注', 'success');
    } finally {
      setSavingNoteId(null);
    }
  };

  const handleDeleteNote = async (note: GrammarNote) => {
    await deleteGrammarNoteFromExcerpt(excerpt.id, note.id);
    if (editingNoteId === note.id) setEditingNoteId(null);
    onDataChanged();
    onNotify(`已删除「${note.point}」`, 'info');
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
        aria-label={`${displayTitle.text} 摘录详情`}
        data-testid="excerpt-detail-sheet"
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-up flex h-full max-h-full w-full max-w-2xl flex-col overflow-hidden bg-[var(--bg-surface)] shadow-2xl sm:h-auto sm:max-h-[88dvh] sm:max-w-xl sm:rounded-3xl sm:border sm:border-[var(--border-strong)]"
      >
        {/* Crisp Sub-Navigation Bar */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={canGoBack ? onGoBack : onClose}
              aria-label={canGoBack ? '返回上一页' : '返回摘录列表'}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-3 text-xs font-semibold text-[var(--text-primary)] active:scale-95"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {canGoBack ? '返回上页' : '返回'}
            </button>
            <LangBadge lang={excerpt.lang} variant="native" size="sm" />
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onTogglePin(excerpt)}
              aria-pressed={Boolean(excerpt.pinned)}
              data-testid="excerpt-detail-pin-btn"
              className={`inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition active:scale-95 ${
                excerpt.pinned
                  ? 'border-amber-500/45 bg-amber-500/15 text-amber-500 dark:text-amber-400'
                  : 'border-transparent bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              }`}
            >
              <Pin className={`h-3.5 w-3.5 ${excerpt.pinned ? 'fill-current' : ''}`} />
              {excerpt.pinned ? '已置顶' : '置顶'}
            </button>
            <button
              type="button"
              onClick={() => onEdit(excerpt)}
              data-testid="excerpt-detail-edit-btn"
              className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-3 text-xs font-medium text-[var(--text-primary)] active:scale-95"
            >
              <Pencil className="h-3.5 w-3.5" />
              编辑
            </button>
            <button
              type="button"
              onClick={() => onDelete(excerpt)}
              aria-label="删除摘录"
              title="删除摘录"
              data-testid="excerpt-detail-delete-btn"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] active:scale-95 hover:bg-rose-500/15 hover:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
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

        {/* Scrollable Detail Content */}
        <div className="scroll-touch flex-1 space-y-5 overflow-y-auto px-4 py-4 pb-safe sm:px-5">
          {/* Title, Source, Time & TTS */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-2">
              <h2
                lang={displayTitle.isFallback ? cfg.htmlLang : undefined}
                className={`${
                  displayTitle.isFallback ? cfg.fontClass : 'font-zh'
                } text-xl font-bold leading-snug tracking-tight text-[var(--text-primary)]`}
              >
                {displayTitle.text}
              </h2>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                {excerpt.pinned && (
                  <span className="inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-500 dark:text-amber-400">
                    <Pin className="h-3 w-3 fill-current" />
                    已置顶
                  </span>
                )}
                {excerpt.source && (
                  <span className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 font-medium text-[var(--text-secondary)]">
                    出处：{excerpt.source}
                  </span>
                )}
                <span className="font-mono-tech text-[11px] text-[var(--text-muted)]">
                  创建于 {formatExcerptDate(excerpt.createdAt)}
                </span>
              </div>

              {excerpt.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {excerpt.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-lg bg-[var(--bg-elevated)] px-2.5 py-0.5 text-xs text-[var(--text-secondary)]"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <SpeakButton
              text={excerpt.originalText}
              lang={excerpt.lang}
              rate={speechRate}
              onWarning={(m) => onNotify(m, 'warning')}
            />
          </div>

          {/* Full Original Text & Translation Comparison */}
          <section className="space-y-2.5 rounded-[22px] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-secondary)]">
                {excerpt.translation ? '原文与译文对照' : '完整原文'}
              </span>
              {alignment.alignable && excerpt.translation && (
                <button
                  type="button"
                  onClick={() => setPreferSplitBlocks((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition active:scale-95 hover:text-[var(--text-primary)]"
                >
                  {showLineByLine ? (
                    <>
                      <Columns2 className="h-3 w-3" />
                      逐行对照
                    </>
                  ) : (
                    <>
                      <AlignLeft className="h-3 w-3" />
                      分段对照
                    </>
                  )}
                </button>
              )}
            </div>

            {showLineByLine ? (
              <div className="space-y-3" data-testid="excerpt-bilingual-aligned">
                {alignment.rows.map((row, idx) =>
                  row.kind === 'spacer' ? (
                    <div key={`sp-${idx}`} className="h-1.5" aria-hidden="true" />
                  ) : (
                    <div
                      key={`pair-${idx}`}
                      className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/80 px-3 py-2.5"
                    >
                      <p
                        lang={cfg.htmlLang}
                        className={`${cfg.fontClass} whitespace-pre-wrap text-[15px] leading-relaxed font-medium text-[var(--text-primary)]`}
                      >
                        {row.original}
                      </p>
                      {row.translation && (
                        <p className="font-zh mt-1 whitespace-pre-wrap text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                          {row.translation}
                        </p>
                      )}
                    </div>
                  ),
                )}
              </div>
            ) : (
              <div className="space-y-3.5" data-testid="excerpt-bilingual-stacked">
                <p
                  lang={cfg.htmlLang}
                  className={`${cfg.fontClass} whitespace-pre-wrap text-[15px] leading-[1.75] text-[var(--text-primary)]`}
                >
                  {excerpt.originalText}
                </p>

                {excerpt.translation && (
                  <div className="border-t border-[var(--border-subtle)] pt-3">
                    <span className="mb-1.5 block text-[11px] font-medium text-[var(--text-muted)]">
                      译文
                    </span>
                    <p className="font-zh whitespace-pre-wrap text-[14px] leading-[1.75] text-[var(--text-secondary)]">
                      {excerpt.translation}
                    </p>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Excerpt Note */}
          {excerpt.note && (
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/70 p-3.5">
              <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                <StickyNote className="h-3.5 w-3.5 text-[var(--en-accent)]" />
                备注
              </div>
              <p className="font-zh whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--text-primary)]">
                {excerpt.note}
              </p>
            </section>
          )}

          {/* Linked Words Chips */}
          <section className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/70 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                <BookOpen className="h-3.5 w-3.5 text-[var(--en-accent)]" />
                关联生词 ({linkedWords.length})
              </div>
              <button
                type="button"
                onClick={() => onEdit(excerpt)}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] active:scale-95"
              >
                <Plus className="h-3 w-3" />
                管理生词
              </button>
            </div>

            {linkedWords.length === 0 ? (
              <p className="font-zh text-xs text-[var(--text-muted)]">
                暂未关联词库生词，点击右上角「管理生词」勾选已有词或添加新词。
              </p>
            ) : (
              <div className="flex flex-wrap gap-2" data-testid="excerpt-linked-words">
                {linkedWords.map((word) => {
                  const wc = LANG_CONFIG[word.lang];
                  return (
                    <button
                      key={word.id}
                      type="button"
                      data-testid="excerpt-word-chip"
                      onClick={() => onOpenWord(word)}
                      style={{
                        borderColor: wc.borderVar,
                        backgroundColor: wc.softVar,
                      }}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-xl border px-3 py-1.5 text-left transition active:scale-95"
                    >
                      {word.lang !== excerpt.lang && <LangBadge lang={word.lang} size="xs" />}
                      <span
                        lang={wc.htmlLang}
                        style={{ color: wc.accentVar }}
                        className={`${wc.fontClass} shrink-0 text-sm font-bold`}
                      >
                        {word.term}
                      </span>
                      {word.meaning ? (
                        <span className="font-zh max-w-[140px] truncate text-xs text-[var(--text-secondary)]">
                          {word.meaning}
                        </span>
                      ) : word.needs_completion ? (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-400">
                          待补全
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* ================= GRAMMAR / PHRASE NOTES SECTION ================= */}
          <section
            data-testid="grammar-notes-section"
            className="space-y-3 rounded-[22px] border border-[var(--border-subtle)] bg-[var(--bg-base)]/80 p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
                <NotebookPen className="h-4 w-4 text-amber-500 dark:text-amber-400" />
                语法 / 短语备注
                <span className="font-mono-tech rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                  {excerpt.grammarNotes.length}
                </span>
              </div>
            </div>

            {/* Existing Grammar Notes List or Light Empty Prompt */}
            {excerpt.grammarNotes.length === 0 ? (
              <p className="font-zh rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-2.5 text-xs text-[var(--text-muted)]">
                看到值得记的语法或短语，记在这里
              </p>
            ) : (
              <div className="space-y-2.5" data-testid="grammar-notes-list">
                {excerpt.grammarNotes.map((note) => {
                  const isEditingThis = editingNoteId === note.id;
                  return (
                    <div
                      key={note.id}
                      data-testid="grammar-note-item"
                      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5"
                    >
                      {isEditingThis ? (
                        <div className="space-y-2.5">
                          <input
                            type="text"
                            value={editPoint}
                            onChange={(e) => setEditPoint(e.target.value)}
                            placeholder="语法点 / 短语"
                            aria-label="编辑语法点或短语"
                            className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-base)] px-3 py-2 text-sm font-semibold text-[var(--text-primary)] focus:outline-none"
                          />
                          <textarea
                            rows={3}
                            value={editExplanation}
                            onChange={(e) => setEditExplanation(e.target.value)}
                            placeholder="讲解（支持多行）"
                            aria-label="编辑语法讲解"
                            className="font-zh w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-sm leading-relaxed text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                          />
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingNoteId(null)}
                              className="h-8 rounded-xl px-3 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={savingNoteId === note.id || !editPoint.trim()}
                              onClick={() => void handleSaveEditNote(note.id)}
                              className="inline-flex h-8 items-center gap-1 rounded-xl bg-[var(--text-primary)] px-3 text-xs font-semibold text-[var(--bg-base)] active:scale-95 disabled:opacity-50"
                            >
                              <Check className="h-3.5 w-3.5" />
                              保存
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="min-w-0 flex-1 space-y-1">
                            <p
                              lang={cfg.htmlLang}
                              className={`${cfg.fontClass} text-[14px] font-bold leading-snug text-[var(--text-primary)]`}
                            >
                              {note.point}
                            </p>
                            {note.explanation && (
                              <p className="font-zh whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--text-secondary)]">
                                {note.explanation}
                              </p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => startEditNote(note)}
                              aria-label={`编辑语法备注 ${note.point}`}
                              data-testid="grammar-note-edit-btn"
                              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteNote(note)}
                              aria-label={`删除语法备注 ${note.point}`}
                              data-testid="grammar-note-delete-btn"
                              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition active:scale-95 hover:bg-rose-500/12 hover:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Inline Add Grammar Note Form */}
            <form
              onSubmit={(e) => void handleAddGrammarNote(e)}
              className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
            >
              <input
                type="text"
                value={newPoint}
                onChange={(e) => setNewPoint(e.target.value)}
                placeholder="语法点 / 短语（如 〜わけにはいかない、take for granted）"
                aria-label="新增语法点或短语"
                data-testid="grammar-note-point-input"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
              <textarea
                rows={2}
                value={newExplanation}
                onChange={(e) => setNewExplanation(e.target.value)}
                placeholder="讲解、用法或搭配说明（支持多行）"
                aria-label="新增语法讲解"
                data-testid="grammar-note-explanation-input"
                className="font-zh w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={addingNote || !newPoint.trim()}
                  data-testid="grammar-note-add-btn"
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--text-primary)] px-4 text-xs font-semibold text-[var(--bg-base)] transition active:scale-95 disabled:opacity-45"
                >
                  <Plus className="h-3.5 w-3.5" />
                  添加
                </button>
              </div>
            </form>
          </section>

          {/* Bottom Delete Action (consistent with WordDetailSheet) */}
          <div className="flex items-center justify-between pt-1 pb-2">
            <button
              type="button"
              onClick={() => onDelete(excerpt)}
              className="inline-flex items-center gap-1.5 rounded-xl px-2 py-1.5 text-xs text-[var(--text-muted)] transition active:scale-95 hover:bg-rose-500/10 hover:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除摘录（可撤销，不影响关联词条）
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
