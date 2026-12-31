import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  NotebookPen,
  Pin,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import {
  createExcerpt,
  createId,
  findOrCreateWordForExcerpt,
  updateExcerpt,
} from '../../db/database';
import { lookupOnlineDictionary, type LookupResult } from '../../services/dictionary';
import type {
  AppSettings,
  EnMeta,
  ExcerptItem,
  GrammarNote,
  JaMeta,
  KoMeta,
  Lang,
  VocabItem,
} from '../../types/vocab';
import { detectLanguage, LANG_CONFIG, LANG_ORDER } from '../../utils/langUtils';
import { LangBadge } from '../shared/LangBadge';

interface ExcerptEditorSheetProps {
  initialLang: Lang;
  editExcerpt?: ExcerptItem | null;
  initialLinkedWordIds?: string[];
  allItems: VocabItem[];
  settings: AppSettings;
  onClose: () => void;
  onSaved: (excerpt: ExcerptItem, isEdit: boolean) => void;
  onNotify: (text: string, tone?: 'info' | 'success' | 'warning') => void;
}

const SOURCE_PRESETS = ['YouTube', '文章', '歌词', '播客', '剧集', 'Muse'] as const;

export function ExcerptEditorSheet({
  initialLang,
  editExcerpt,
  initialLinkedWordIds = [],
  allItems,
  settings,
  onClose,
  onSaved,
  onNotify,
}: ExcerptEditorSheetProps) {
  const isEdit = Boolean(editExcerpt);

  const [lang, setLang] = useState<Lang>(editExcerpt?.lang ?? initialLang);
  const [manualLangLocked, setManualLangLocked] = useState<boolean>(isEdit);
  const [autoDetectedLang, setAutoDetectedLang] = useState<Lang | null>(null);

  const [title, setTitle] = useState(editExcerpt?.title ?? '');
  const [originalText, setOriginalText] = useState(editExcerpt?.originalText ?? '');
  const [translation, setTranslation] = useState(editExcerpt?.translation ?? '');
  const [source, setSource] = useState(editExcerpt?.source ?? '');
  const [note, setNote] = useState(editExcerpt?.note ?? '');
  const [pinned, setPinned] = useState<boolean>(Boolean(editExcerpt?.pinned));

  const [tags, setTags] = useState<string[]>(editExcerpt?.tags ?? []);
  const [tagInput, setTagInput] = useState('');

  // Linked word IDs (existing + newly created during this editor session)
  const [selectedWordIds, setSelectedWordIds] = useState<string[]>(initialLinkedWordIds);
  const [createdWordsLocal, setCreatedWordsLocal] = useState<VocabItem[]>([]);
  const [wordSearch, setWordSearch] = useState('');

  // Add new word inline (supports dictionary lookup completion OR direct active+needs_completion insert)
  const [newWordTerm, setNewWordTerm] = useState('');
  const [newWordMeaning, setNewWordMeaning] = useState('');
  const [newWordLang, setNewWordLang] = useState<Lang>(editExcerpt?.lang ?? initialLang);
  const [newWordLangCustom, setNewWordLangCustom] = useState(false);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupCandidates, setLookupCandidates] = useState<LookupResult[]>([]);
  const [lookupMessage, setLookupMessage] = useState<string | null>(null);
  const [addingWord, setAddingWord] = useState(false);

  // Optional pre-filled grammar notes
  const [grammarNotes, setGrammarNotes] = useState<GrammarNote[]>(editExcerpt?.grammarNotes ?? []);
  const [showGrammarSection, setShowGrammarSection] = useState<boolean>(
    (editExcerpt?.grammarNotes.length ?? 0) > 0,
  );
  const [gnPoint, setGnPoint] = useState('');
  const [gnExplanation, setGnExplanation] = useState('');

  const [saving, setSaving] = useState(false);
  const originalRef = useRef<HTMLTextAreaElement>(null);

  // Combine live allItems with any words created inside this modal so chips render immediately
  const mergedVocabById = useMemo(() => {
    const map = new Map<string, VocabItem>();
    for (const item of allItems) map.set(item.id, item);
    for (const item of createdWordsLocal) {
      if (!map.has(item.id)) map.set(item.id, item);
    }
    return map;
  }, [allItems, createdWordsLocal]);

  const selectedWords = useMemo(
    () =>
      selectedWordIds
        .map((id) => mergedVocabById.get(id))
        .filter((x): x is VocabItem => Boolean(x)),
    [selectedWordIds, mergedVocabById],
  );

  const searchableVocab = useMemo(() => {
    const q = wordSearch.trim().toLowerCase();
    const list = Array.from(mergedVocabById.values()).filter((item) => {
      if (!q) return item.lang === lang;
      if (item.term.toLowerCase().includes(q)) return true;
      if (item.meaning.toLowerCase().includes(q)) return true;
      if (item.lang === 'ja' && (item.meta as JaMeta).reading?.toLowerCase().includes(q)) {
        return true;
      }
      if (item.lang === 'ko' && (item.meta as KoMeta).hanja?.toLowerCase().includes(q)) {
        return true;
      }
      return false;
    });
    // Current language first, then most recently updated
    return list
      .sort((a, b) => Number(b.lang === lang) - Number(a.lang === lang) || b.updatedAt - a.updatedAt)
      .slice(0, 20);
  }, [mergedVocabById, wordSearch, lang]);

  const effectiveNewWordLang = newWordLangCustom ? newWordLang : lang;
  const cfg = LANG_CONFIG[lang];

  const handleOriginalTextChange = (val: string) => {
    setOriginalText(val);
    if (!val.trim()) {
      if (!isEdit) setManualLangLocked(false);
      setAutoDetectedLang(null);
      return;
    }
    if (!manualLangLocked) {
      const detected = detectLanguage(val, { defaultKanjiToJa: false });
      if (detected) {
        setLang(detected);
        setAutoDetectedLang(detected);
      }
    }
  };

  const handleManualLangChange = (nextLang: Lang) => {
    setLang(nextLang);
    setManualLangLocked(true);
    setAutoDetectedLang(null);
  };

  const addTag = () => {
    const clean = tagInput.trim().replace(/^#/, '');
    if (!clean) return;
    if (!tags.includes(clean)) {
      setTags((prev) => [...prev, clean]);
    }
    setTagInput('');
  };

  const toggleWordId = (id: string) => {
    setSelectedWordIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleLookupNewWord = async () => {
    const cleanTerm = newWordTerm.trim();
    if (!cleanTerm) {
      onNotify('请先输入要查询的新词', 'warning');
      return;
    }
    setLookupLoading(true);
    setLookupMessage(null);
    setLookupCandidates([]);
    try {
      const res = await lookupOnlineDictionary(cleanTerm, effectiveNewWordLang, {
        krdictApiKey: settings.krdictApiKey,
        dictProxyBaseUrl: settings.dictProxyBaseUrl,
        direction: 'foreign-to-zh',
      });
      if (res.results.length > 0) {
        setLookupCandidates(res.results.slice(0, 3));
      } else {
        setLookupMessage('未查到在线词典结果，可直接点击「入库并关联」标记待补全');
      }
    } catch {
      setLookupMessage('当前无法连接在线词典，可直接点击「入库并关联」标记待补全');
    } finally {
      setLookupLoading(false);
    }
  };

  const handleLinkLookupCandidate = async (candidate: LookupResult) => {
    setAddingWord(true);
    try {
      const ex = candidate.examples[0];
      const res = await findOrCreateWordForExcerpt({
        lang: candidate.lang,
        term: candidate.term,
        meaning: candidate.meaning || candidate.secondaryMeanings?.[0] || newWordMeaning.trim(),
        meta: candidate.meta,
        pos: candidate.pos,
        context: ex
          ? {
              sentence: ex.sentence,
              translation: ex.translation,
              source: ex.source || source.trim() || undefined,
            }
          : undefined,
        needsCompletion: false,
      });
      setCreatedWordsLocal((prev) =>
        prev.some((w) => w.id === res.item.id) ? prev : [...prev, res.item],
      );
      setSelectedWordIds((prev) => (prev.includes(res.item.id) ? prev : [...prev, res.item.id]));
      setNewWordTerm('');
      setNewWordMeaning('');
      setLookupCandidates([]);
      setLookupMessage(null);
      onNotify(
        res.existed
          ? `「${res.item.term}」已在词库中，已直接关联（保留原复习进度）`
          : `已查词入库「${res.item.term}」并自动关联`,
        'success',
      );
    } finally {
      setAddingWord(false);
    }
  };

  const handleQuickAddNewWord = async () => {
    const cleanTerm = newWordTerm.trim();
    if (!cleanTerm) {
      onNotify('请先输入新词', 'warning');
      return;
    }
    setAddingWord(true);
    try {
      // Pick the first line of originalText containing the word as a helpful context sentence if available
      const matchingLine = originalText
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.toLowerCase().includes(cleanTerm.toLowerCase()));

      const res = await findOrCreateWordForExcerpt({
        lang: effectiveNewWordLang,
        term: cleanTerm,
        meaning: newWordMeaning.trim(),
        context: matchingLine
          ? { sentence: matchingLine, source: source.trim() || undefined }
          : undefined,
        needsCompletion: true,
      });

      setCreatedWordsLocal((prev) =>
        prev.some((w) => w.id === res.item.id) ? prev : [...prev, res.item],
      );
      setSelectedWordIds((prev) => (prev.includes(res.item.id) ? prev : [...prev, res.item.id]));
      setNewWordTerm('');
      setNewWordMeaning('');
      setLookupCandidates([]);
      setLookupMessage(null);

      onNotify(
        res.existed
          ? `「${res.item.term}」已在词库中，已直接关联（保留原复习进度）`
          : `已将新词「${res.item.term}」入库（待补全）并自动关联`,
        'success',
      );
    } finally {
      setAddingWord(false);
    }
  };

  const handleAddPrefillGrammarNote = () => {
    const p = gnPoint.trim();
    const ex = gnExplanation.trim();
    if (!p) {
      onNotify('请输入语法点或短语', 'warning');
      return;
    }
    setGrammarNotes((prev) => [...prev, { id: createId('gn'), point: p, explanation: ex }]);
    setGnPoint('');
    setGnExplanation('');
  };

  const handleSubmit = async () => {
    const cleanOrig = originalText.trim();
    if (!cleanOrig) {
      onNotify('请先输入摘录原文', 'warning');
      originalRef.current?.focus();
      return;
    }

    // If user typed a grammar note draft without pressing "+" yet, include it automatically!
    const finalGrammarNotes = [...grammarNotes];
    if (gnPoint.trim()) {
      finalGrammarNotes.push({
        id: createId('gn'),
        point: gnPoint.trim(),
        explanation: gnExplanation.trim(),
      });
    }

    setSaving(true);
    try {
      if (isEdit && editExcerpt) {
        const updated = await updateExcerpt(editExcerpt.id, {
          lang,
          title,
          originalText: cleanOrig,
          translation,
          source,
          note,
          tags,
          grammarNotes: finalGrammarNotes,
          pinned,
          wordIds: selectedWordIds,
        });
        if (updated) {
          onSaved(updated, true);
        }
      } else {
        const created = await createExcerpt({
          lang,
          title,
          originalText: cleanOrig,
          translation,
          source,
          note,
          tags,
          grammarNotes: finalGrammarNotes,
          pinned,
          wordIds: selectedWordIds,
        });
        onSaved(created, false);
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/65 pt-safe backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isEdit ? '编辑摘录' : '新建摘录'}
        data-testid="excerpt-editor-sheet"
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-up flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-[26px] border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl sm:rounded-3xl"
      >
        {/* iOS grab handle */}
        <div className="flex justify-center pt-2.5 pb-1 sm:hidden">
          <div className="h-1 w-10 rounded-full bg-[var(--border-strong)]" />
        </div>

        {/* Sheet Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <h2 className="font-zh text-[15px] font-semibold text-[var(--text-primary)]">
              {isEdit ? '编辑摘录' : '新建摘录'}
            </h2>
            {autoDetectedLang && !isEdit && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                <Sparkles className="h-3 w-3 text-amber-400" />
                已识别为{LANG_CONFIG[autoDetectedLang].zhName}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] active:scale-95 hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Form Body */}
        <div className="scroll-touch flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {/* Language Segmented Selector */}
          <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-[var(--bg-elevated)] p-1">
            {LANG_ORDER.map((l) => {
              const c = LANG_CONFIG[l];
              const active = lang === l;
              return (
                <button
                  key={l}
                  type="button"
                  aria-pressed={active}
                  data-testid={`editor-lang-${l}`}
                  onClick={() => handleManualLangChange(l)}
                  style={
                    active
                      ? {
                          color: c.accentVar,
                          backgroundColor: c.softVar,
                          borderColor: c.borderVar,
                        }
                      : undefined
                  }
                  className={`flex h-9 items-center justify-center rounded-xl border text-[13px] font-semibold transition active:scale-[0.98] ${
                    active
                      ? 'shadow-xs'
                      : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span lang={c.htmlLang} className={c.fontClass}>
                    {c.nativeName}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Title */}
          <div className="space-y-1.5">
            <label className="flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
              <span>标题</span>
              <span className="text-[11px] text-[var(--text-muted)]">可留空，默认取原文首行</span>
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例：第 3 集咖啡馆独白 / 副歌片段"
              data-testid="excerpt-title-input"
              className="font-zh w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>

          {/* Original Text */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              原文 <span className="text-rose-400">*</span>
            </label>
            <textarea
              ref={originalRef}
              rows={5}
              required
              lang={cfg.htmlLang}
              value={originalText}
              onChange={(e) => handleOriginalTextChange(e.target.value)}
              placeholder={`粘贴或输入${cfg.zhName}原文片段（支持多行）...`}
              data-testid="excerpt-original-input"
              className={`${cfg.fontClass} w-full rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-base)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--text-primary)] placeholder:font-zh placeholder:text-[var(--text-muted)] focus:border-[var(--text-secondary)] focus:outline-none`}
            />
          </div>

          {/* Translation */}
          <div className="space-y-1.5">
            <label className="flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
              <span>译文（可选）</span>
              <span className="text-[11px] text-[var(--text-muted)]">
                与原文行数一致时详情页优先逐行对照
              </span>
            </label>
            <textarea
              rows={4}
              value={translation}
              onChange={(e) => setTranslation(e.target.value)}
              placeholder="粘贴对应译文（保留换行）..."
              data-testid="excerpt-translation-input"
              className="font-zh w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>

          {/* Source + Quick Presets */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              来源（视频名 / 文章 / 歌名）
            </label>
            <input
              type="text"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              placeholder="例：YouTube · 東京散歩 Vlog / Lemon 歌词"
              data-testid="excerpt-source-input"
              className="font-zh w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
            />
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {SOURCE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setSource(preset)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-0.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          {/* Pin Excerpt Toggle */}
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 py-2.5">
            <div className="flex items-center gap-2 text-xs">
              <Pin
                className={`h-3.5 w-3.5 ${
                  pinned ? 'fill-current text-amber-500 dark:text-amber-400' : 'text-[var(--text-muted)]'
                }`}
              />
              <span className="font-medium text-[var(--text-primary)]">置顶此摘录</span>
              <span className="text-[11px] text-[var(--text-muted)]">置顶项始终排在列表最前</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={pinned}
              data-testid="excerpt-editor-pin-toggle"
              onClick={() => setPinned((v) => !v)}
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                pinned ? 'bg-amber-500' : 'bg-[var(--bg-elevated)] border border-[var(--border-strong)]'
              }`}
            >
              <span
                className={`block h-4.5 w-4.5 rounded-full bg-white shadow-xs transition-transform ${
                  pinned ? 'translate-x-5.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          {/* Note */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              备注（可选）
            </label>
            <textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="记录背景语境、说话人情绪或听译心得..."
              data-testid="excerpt-note-input"
              className="font-zh w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 py-2 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>

          {/* Tags */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">标签</label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addTag();
                  }
                }}
                placeholder="输入标签后回车或点加号（如 歌词、口语）"
                data-testid="excerpt-tag-input"
                className="font-zh flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <button
                type="button"
                onClick={addTag}
                aria-label="添加标签"
                className="inline-flex h-10 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-xs font-medium text-[var(--text-primary)] active:scale-95"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {tags.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs text-[var(--text-primary)]"
                  >
                    #{t}
                    <button
                      type="button"
                      onClick={() => setTags((prev) => prev.filter((x) => x !== t))}
                      aria-label={`移除标签 ${t}`}
                    >
                      <X className="h-3 w-3 text-[var(--text-muted)]" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* ================= LINKED WORDS PICKER + NEW WORD CAPTURE ================= */}
          <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/75 p-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <BookOpen className="h-3.5 w-3.5 text-[var(--en-accent)]" />
                关联生词 ({selectedWords.length})
              </div>
              <span className="text-[11px] text-[var(--text-muted)]">
                已有词不改进度 · 新词自动入库
              </span>
            </div>

            {/* Selected Word Chips */}
            {selectedWords.length > 0 && (
              <div className="flex flex-wrap gap-1.5" data-testid="editor-selected-words">
                {selectedWords.map((w) => {
                  const wc = LANG_CONFIG[w.lang];
                  return (
                    <span
                      key={w.id}
                      style={{
                        borderColor: wc.borderVar,
                        backgroundColor: wc.softVar,
                        color: wc.accentVar,
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-semibold"
                    >
                      <span lang={wc.htmlLang} className={wc.fontClass}>
                        {w.term}
                      </span>
                      {w.needs_completion && (
                        <span className="rounded bg-amber-500/20 px-1 text-[10px] text-amber-400">
                          待补全
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => toggleWordId(w.id)}
                        aria-label={`取消关联 ${w.term}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}

            {/* 1. Search & Check Existing Vault Words */}
            <div className="space-y-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={wordSearch}
                  onChange={(e) => setWordSearch(e.target.value)}
                  placeholder="从现有词库搜索并勾选生词..."
                  data-testid="editor-word-search-input"
                  className="font-zh w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2 pr-3 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                />
              </div>

              <div className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
                {searchableVocab.length === 0 ? (
                  <p className="py-2 text-center text-[11px] text-[var(--text-muted)]">
                    词库中未找到匹配词条，可在下方直接添加新词
                  </p>
                ) : (
                  searchableVocab.map((item) => {
                    const checked = selectedWordIds.includes(item.id);
                    const ic = LANG_CONFIG[item.lang];
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => toggleWordId(item.id)}
                        data-testid={`editor-word-option-${item.term}`}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left text-xs transition ${
                          checked
                            ? 'border-emerald-500/40 bg-emerald-500/10'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <LangBadge lang={item.lang} size="xs" />
                          <span
                            lang={ic.htmlLang}
                            className={`${ic.fontClass} shrink-0 font-semibold text-[var(--text-primary)]`}
                          >
                            {item.term}
                          </span>
                          <span className="font-zh truncate text-[var(--text-muted)]">
                            {item.meaning || '（待补全）'}
                          </span>
                        </div>
                        {checked ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        ) : (
                          <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* 2. Add Brand-New Word (Lookup Completion or Direct Insert Pending Completion) */}
            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                  手动输入新词入库并关联
                </span>
                <div className="flex items-center gap-1">
                  {LANG_ORDER.map((l) => (
                    <button
                      key={l}
                      type="button"
                      onClick={() => {
                        setNewWordLang(l);
                        setNewWordLangCustom(true);
                      }}
                      className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                        effectiveNewWordLang === l
                          ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {LANG_CONFIG[l].shortLabel}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                <input
                  type="text"
                  lang={LANG_CONFIG[effectiveNewWordLang].htmlLang}
                  value={newWordTerm}
                  onChange={(e) => {
                    setNewWordTerm(e.target.value);
                    setLookupCandidates([]);
                    setLookupMessage(null);
                  }}
                  placeholder={`新词（${LANG_CONFIG[effectiveNewWordLang].zhName}）`}
                  data-testid="editor-new-word-input"
                  className={`${LANG_CONFIG[effectiveNewWordLang].fontClass} rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:font-zh placeholder:text-[var(--text-muted)] focus:outline-none`}
                />
                <input
                  type="text"
                  value={newWordMeaning}
                  onChange={(e) => setNewWordMeaning(e.target.value)}
                  placeholder="释义（可留空，入库后自动补全）"
                  data-testid="editor-new-word-meaning-input"
                  className="font-zh rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={lookupLoading || addingWord || !newWordTerm.trim()}
                  onClick={() => void handleLookupNewWord()}
                  data-testid="editor-lookup-word-btn"
                  className="inline-flex h-8 items-center gap-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] active:scale-95 disabled:opacity-45"
                >
                  {lookupLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-violet-400" />
                  )}
                  查词补全
                </button>
                <button
                  type="button"
                  disabled={addingWord || !newWordTerm.trim()}
                  onClick={() => void handleQuickAddNewWord()}
                  data-testid="editor-add-new-word-btn"
                  className="inline-flex h-8 items-center gap-1 rounded-xl bg-[var(--en-accent)] px-3 text-xs font-semibold text-white active:scale-95 disabled:opacity-45"
                >
                  {addingWord ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  入库并关联
                </button>
              </div>

              {lookupMessage && (
                <p className="font-zh text-[11px] text-[var(--text-muted)]">{lookupMessage}</p>
              )}

              {lookupCandidates.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <span className="text-[11px] text-[var(--text-muted)]">
                    点选词典结果立即入库并关联：
                  </span>
                  {lookupCandidates.map((cand) => {
                    const subHint =
                      cand.lang === 'ja'
                        ? (cand.meta as JaMeta).reading
                        : cand.lang === 'en'
                          ? (cand.meta as EnMeta).phonetic
                          : (cand.meta as KoMeta).actualPronunciation || (cand.meta as KoMeta).hanja;
                    return (
                    <button
                      key={cand.id}
                      type="button"
                      disabled={addingWord}
                      onClick={() => void handleLinkLookupCandidate(cand)}
                      className="flex w-full items-center justify-between gap-2 rounded-xl border border-violet-400/35 bg-violet-500/10 px-3 py-2 text-left text-xs transition active:scale-[0.99]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            lang={LANG_CONFIG[cand.lang].htmlLang}
                            className={`${LANG_CONFIG[cand.lang].fontClass} font-bold text-[var(--text-primary)]`}
                          >
                            {cand.term}
                          </span>
                          {subHint && subHint !== cand.term && (
                            <span className="text-[11px] text-[var(--text-secondary)]">
                              {subHint}
                            </span>
                          )}
                        </div>
                        <p className="font-zh mt-0.5 truncate text-[11px] text-[var(--text-secondary)]">
                          {cand.meaning}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-lg bg-violet-500/20 px-2 py-1 text-[11px] font-semibold text-violet-300">
                        选用关联
                      </span>
                    </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* ================= OPTIONAL PRE-FILL GRAMMAR NOTES ================= */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/60">
            <button
              type="button"
              onClick={() => setShowGrammarSection((v) => !v)}
              className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span className="flex items-center gap-1.5">
                <NotebookPen className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />
                预填语法 / 短语备注（可选 · 已加 {grammarNotes.length} 条）
              </span>
              {showGrammarSection ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>

            {showGrammarSection && (
              <div className="animate-fade-in space-y-2.5 border-t border-[var(--border-subtle)] p-3.5">
                {grammarNotes.length > 0 && (
                  <div className="space-y-1.5">
                    {grammarNotes.map((g) => (
                      <div
                        key={g.id}
                        className="flex items-start justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-[var(--text-primary)]">{g.point}</div>
                          {g.explanation && (
                            <div className="font-zh mt-0.5 whitespace-pre-wrap text-[var(--text-secondary)]">
                              {g.explanation}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setGrammarNotes((prev) => prev.filter((x) => x.id !== g.id))
                          }
                          aria-label={`移除 ${g.point}`}
                          className="rounded-lg p-1 text-[var(--text-muted)] hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-2">
                  <input
                    type="text"
                    value={gnPoint}
                    onChange={(e) => setGnPoint(e.target.value)}
                    placeholder="语法点 / 短语"
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none"
                  />
                  <textarea
                    rows={2}
                    value={gnExplanation}
                    onChange={(e) => setGnExplanation(e.target.value)}
                    placeholder="讲解（支持多行）"
                    className="font-zh w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={!gnPoint.trim()}
                      onClick={handleAddPrefillGrammarNote}
                      className="inline-flex h-8 items-center gap-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 text-xs font-semibold text-[var(--text-primary)] active:scale-95 disabled:opacity-45"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      加入列表
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 pb-safe">
          <button
            type="button"
            onClick={onClose}
            className="h-10 rounded-xl px-4 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving || !originalText.trim()}
            onClick={() => void handleSubmit()}
            data-testid="excerpt-save-btn"
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[var(--text-primary)] px-5 text-xs font-semibold text-[var(--bg-base)] transition active:scale-95 disabled:opacity-45"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {isEdit ? '保存修改' : '保存摘录'}
          </button>
        </div>
      </div>
    </div>
  );
}
