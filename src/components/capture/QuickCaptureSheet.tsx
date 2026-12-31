import {
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Flame,
  Link2,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import {
  captureWord,
  createId,
  updateVocabItem,
  type CaptureWordInput,
} from '../../db/database';
import { markPosManuallySet } from '../../services/museApi';
import {
  createEmptyMeta,
  POS_COARSE_LIST,
  type ContextEntry,
  type EnMeta,
  type JaMeta,
  type KoMeta,
  type Lang,
  type PosCoarse,
  type PosTag,
  type VocabItem,
  type WordStatus,
} from '../../types/vocab';
import {
  detectLanguage,
  EN_REGISTER_LABELS,
  findSmartCognateCandidates,
  LANG_CONFIG,
  LANG_ORDER,
  normalizeTerm,
  PITCH_PRESETS,
} from '../../utils/langUtils';
import {
  formatPosTagLabel,
  getEffectivePosTags,
  mergePosLists,
  normalizePosList,
  POS_DETAIL_PRESETS,
  posTagsToLegacyMetaString,
} from '../../utils/posUtils';
import { LangBadge } from '../shared/LangBadge';
import { PitchAccentChart } from '../shared/PitchAccentChart';

interface QuickCaptureSheetProps {
  initialLang: Lang;
  defaultStatus: 'inbox' | 'active';
  editItem?: VocabItem | null;
  prefill?: Partial<CaptureWordInput> | null;
  allItems: VocabItem[];
  onClose: () => void;
  onSaved: (item: VocabItem, info: { wasDuplicate?: boolean; isEdit?: boolean }) => void;
  onOpenExisting?: (item: VocabItem) => void;
  onNotify: (text: string, tone?: 'info' | 'success' | 'warning') => void;
}

const SOURCE_PRESETS = ['YouTube', '播客', '剧集', '文章', '小说', '日常'] as const;

export function QuickCaptureSheet({
  initialLang,
  defaultStatus,
  editItem,
  prefill,
  allItems,
  onClose,
  onSaved,
  onOpenExisting,
  onNotify,
}: QuickCaptureSheetProps) {
  const isEdit = Boolean(editItem);

  const [lang, setLang] = useState<Lang>(editItem?.lang ?? prefill?.lang ?? initialLang);
  const [autoDetectedLang, setAutoDetectedLang] = useState<Lang | null>(null);
  const [manualLangLocked, setManualLangLocked] = useState<boolean>(isEdit || Boolean(prefill?.lang));

  const [term, setTerm] = useState(() => editItem?.term ?? prefill?.term ?? '');
  const [meaning, setMeaning] = useState(() => editItem?.meaning ?? prefill?.meaning ?? '');
  const [status, setStatus] = useState<WordStatus>(
    () => editItem?.status ?? prefill?.status ?? defaultStatus,
  );
  const [showDetails, setShowDetails] = useState<boolean>(
    isEdit || Boolean(prefill?.meta || prefill?.context?.sentence || prefill?.pos?.length),
  );

  // Two-level multi-POS state
  const [posTags, setPosTags] = useState<PosTag[]>(() => {
    if (editItem) return getEffectivePosTags(editItem);
    if (prefill?.pos && prefill.pos.length > 0) return normalizePosList(prefill.pos);
    return [];
  });
  const [posTouched, setPosTouched] = useState(false);
  const [draftCoarse, setDraftCoarse] = useState<PosCoarse>('名词');
  const [draftDetail, setDraftDetail] = useState('');

  // Language-specific metas
  const [jaMeta, setJaMeta] = useState<JaMeta>(() => {
    const src = editItem?.lang === 'ja' ? editItem.meta : prefill?.lang === 'ja' ? prefill.meta : null;
    if (src) {
      const m = src as JaMeta;
      return {
        reading: m.reading ?? '',
        kanji: m.kanji ?? '',
        pitchAccent: m.pitchAccent ?? '',
        pos: m.pos ?? '',
        pairedVerb: m.pairedVerb ?? '',
      };
    }
    return createEmptyMeta('ja') as JaMeta;
  });
  const [enMeta, setEnMeta] = useState<EnMeta>(() => {
    const src = editItem?.lang === 'en' ? editItem.meta : prefill?.lang === 'en' ? prefill.meta : null;
    if (src) {
      const m = src as EnMeta;
      return {
        phonetic: m.phonetic ?? '',
        collocations: m.collocations ?? [],
        register: m.register ?? 'neutral',
        nuance: m.nuance ?? '',
      };
    }
    return createEmptyMeta('en') as EnMeta;
  });
  const [koMeta, setKoMeta] = useState<KoMeta>(() => {
    const src = editItem?.lang === 'ko' ? editItem.meta : prefill?.lang === 'ko' ? prefill.meta : null;
    if (src) {
      const m = src as KoMeta;
      return {
        baseForm: m.baseForm ?? '',
        actualPronunciation: m.actualPronunciation ?? '',
        hanja: m.hanja ?? '',
        pos: m.pos ?? '',
      };
    }
    return createEmptyMeta('ko') as KoMeta;
  });
  const [collocationInput, setCollocationInput] = useState('');

  // Context sentence fields (for quick capture or editing existing contexts)
  const [contexts, setContexts] = useState<ContextEntry[]>(() => editItem?.contexts ?? []);
  const [sentence, setSentence] = useState(() => prefill?.context?.sentence ?? '');
  const [translation, setTranslation] = useState(() => prefill?.context?.translation ?? '');
  const [source, setSource] = useState(() => prefill?.context?.source ?? '');

  // Tags & cognate links
  const [tags, setTags] = useState<string[]>(() => editItem?.tags ?? prefill?.tags ?? []);
  const [tagInput, setTagInput] = useState('');
  const [linkedIds, setLinkedIds] = useState<string[]>(() => editItem?.linkedIds ?? []);

  const [saving, setSaving] = useState(false);

  const termInputRef = useRef<HTMLInputElement>(null);
  const sentenceRef = useRef<HTMLTextAreaElement>(null);

  // Instantaneous duplicate lookup in same language
  const duplicateItem = useMemo(() => {
    if (isEdit) return null;
    const norm = normalizeTerm(term, lang);
    if (!norm) return null;
    return (
      allItems.find((item) => {
        if (item.lang !== lang) return false;
        if (normalizeTerm(item.term, lang) === norm) return true;
        if (lang === 'ja') {
          const m = item.meta as JaMeta;
          if (m.kanji && normalizeTerm(m.kanji, lang) === norm) return true;
        }
        if (lang === 'ko') {
          const m = item.meta as KoMeta;
          if (m.baseForm && normalizeTerm(m.baseForm, lang) === norm) return true;
        }
        return false;
      }) ?? null
    );
  }, [isEdit, term, lang, allItems]);

  const currentMeta = useMemo<VocabItem['meta']>(() => {
    if (lang === 'ja') {
      const hasKanji = /[\u4E00-\u9FFF]/.test(term);
      return {
        ...jaMeta,
        kanji: jaMeta.kanji?.trim() || (hasKanji ? term.trim() : undefined),
        reading: jaMeta.reading.trim() || (!hasKanji ? term.trim() : ''),
        pitchAccent: jaMeta.pitchAccent?.trim() || undefined,
        pos: jaMeta.pos?.trim() || undefined,
        pairedVerb: jaMeta.pairedVerb?.trim() || undefined,
      };
    }
    if (lang === 'en') {
      return {
        phonetic: enMeta.phonetic?.trim() || undefined,
        collocations: enMeta.collocations,
        register: enMeta.register,
        nuance: enMeta.nuance?.trim() || undefined,
      };
    }
    return {
      baseForm: koMeta.baseForm?.trim() || undefined,
      actualPronunciation: koMeta.actualPronunciation?.trim() || undefined,
      hanja: koMeta.hanja?.trim() || undefined,
      pos: koMeta.pos?.trim() || undefined,
    };
  }, [lang, term, jaMeta, enMeta, koMeta]);

  const smartCognates = useMemo(() => {
    if (!term.trim() && !meaning.trim()) return [];
    return findSmartCognateCandidates(
      { id: editItem?.id, lang, term, meaning, meta: currentMeta },
      allItems,
    );
  }, [editItem?.id, lang, term, meaning, currentMeta, allItems]);

  const cfg = LANG_CONFIG[lang];

  const handleTermChange = (val: string) => {
    setTerm(val);
    if (!val.trim()) {
      if (!isEdit) setManualLangLocked(false);
      setAutoDetectedLang(null);
      return;
    }
    if (!manualLangLocked) {
      const detected = detectLanguage(val);
      if (detected) {
        setLang(detected);
        setAutoDetectedLang(detected);
      }
    }
  };

  const handleManualLangSelect = (nextLang: Lang) => {
    setLang(nextLang);
    // Only lock auto-detection if the user is overriding the language for already-entered text (e.g. pure Kanji)
    setManualLangLocked(isEdit || term.trim().length > 0);
    setAutoDetectedLang(null);
  };

  const handlePasteClipboard = async () => {
    if (!navigator.clipboard?.readText) {
      onNotify('当前浏览器未开放剪贴板读取，请直接在输入框内长按粘贴', 'info');
      termInputRef.current?.focus();
      return;
    }
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        onNotify('剪贴板为空', 'info');
        return;
      }
      // If clipboard text looks like a full sentence (contains punctuation or >= 25 chars), place in sentence box if term already filled, else handle smartly
      if (term.trim() && (text.length > 18 || /[。！？.!?]/.test(text))) {
        setSentence(text);
        setShowDetails(true);
        onNotify('已粘贴到语境例句', 'success');
      } else {
        handleTermChange(text);
        onNotify('已粘贴词条', 'success');
      }
    } catch {
      onNotify('iOS Safari 请轻点输入框并点击「粘贴」', 'info');
      termInputRef.current?.focus();
    }
  };

  /**
   * iOS-friendly 1-tap helper to wrap selected text (or matching term) in {{cloze}} brackets.
   */
  const handleInsertCloze = () => {
    const el = sentenceRef.current;
    if (!sentence.trim()) {
      const sample = term.trim() ? `{{${term.trim()}}}` : '{{}}';
      setSentence(sample);
      return;
    }

    if (el && el.selectionStart !== el.selectionEnd) {
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const selected = sentence.slice(start, end);
      if (selected.startsWith('{{') && selected.endsWith('}}')) return;
      const next = `${sentence.slice(0, start)}{{${selected}}}${sentence.slice(end)}`;
      setSentence(next);
      return;
    }

    // Auto-wrap first occurrence of term if not already wrapped
    const target = term.trim();
    if (target && sentence.includes(target) && !sentence.includes(`{{${target}}}`)) {
      setSentence(sentence.replace(target, `{{${target}}}`));
      onNotify(`已自动为「${target}」添加 {{挖空}} 标记`, 'success');
    } else {
      onNotify('在例句中选中目标词后点此按钮，即可一键包裹 {{挖空}}', 'info');
    }
  };

  const addCollocation = () => {
    const clean = collocationInput.trim();
    if (!clean) return;
    if (!enMeta.collocations.includes(clean)) {
      setEnMeta((prev) => ({ ...prev, collocations: [...prev.collocations, clean] }));
    }
    setCollocationInput('');
  };

  const addTag = () => {
    const clean = tagInput.trim().replace(/^#/, '');
    if (!clean) return;
    if (!tags.includes(clean)) {
      setTags((prev) => [...prev, clean]);
    }
    setTagInput('');
  };

  const handleAddPosTag = () => {
    const cleanDetail = draftDetail.trim();
    const nextTag: PosTag = cleanDetail ? { coarse: draftCoarse, detail: cleanDetail } : { coarse: draftCoarse };
    setPosTags((prev) => mergePosLists(prev, [nextTag]));
    setPosTouched(true);
    setDraftDetail('');
  };

  const handleRemovePosTag = (idx: number) => {
    setPosTags((prev) => prev.filter((_, i) => i !== idx));
    setPosTouched(true);
  };

  const toggleLinkedId = (id: string) => {
    setLinkedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const removeExistingContext = (ctxId: string) => {
    setContexts((prev) => prev.filter((c) => c.id !== ctxId));
  };

  const submitForm = async (keepOpenForNext: boolean) => {
    const cleanTerm = term.trim();
    if (!cleanTerm) {
      onNotify('请先输入词条', 'warning');
      termInputRef.current?.focus();
      return;
    }

    setSaving(true);
    try {
      const normalizedPos = normalizePosList(posTags);
      const syncedMeta: VocabItem['meta'] =
        lang === 'ja'
          ? {
              ...(currentMeta as JaMeta),
              pos:
                posTagsToLegacyMetaString(normalizedPos) ||
                (currentMeta as JaMeta).pos ||
                undefined,
            }
          : lang === 'ko'
            ? {
                ...(currentMeta as KoMeta),
                pos:
                  posTagsToLegacyMetaString(normalizedPos) ||
                  (currentMeta as KoMeta).pos ||
                  undefined,
              }
            : currentMeta;

      if (isEdit && editItem) {
        const nextContexts = [...contexts];
        if (sentence.trim()) {
          nextContexts.unshift({
            id: createId('ctx'),
            sentence: sentence.trim(),
            translation: translation.trim() || undefined,
            source: source.trim() || undefined,
            addedAt: Date.now(),
          });
        }
        const finalPosForEdit =
          normalizedPos.length > 0 ? normalizedPos : posTouched ? [{ coarse: '其他' as const }] : undefined;
        const updated = await updateVocabItem(editItem.id, {
          lang,
          term: cleanTerm,
          meaning: meaning.trim(),
          status,
          meta: syncedMeta,
          ...(finalPosForEdit ? { pos: finalPosForEdit } : {}),
          contexts: nextContexts,
          tags,
          linkedIds,
        });
        if (updated) {
          if (posTouched) {
            await markPosManuallySet(updated.id);
          }
          onSaved(updated, { isEdit: true });
        }
        onClose();
      } else {
        const res = await captureWord({
          lang,
          term: cleanTerm,
          meaning: meaning.trim(),
          status,
          meta: syncedMeta,
          pos: normalizedPos.length > 0 ? normalizedPos : undefined,
          context: sentence.trim()
            ? { sentence: sentence.trim(), translation, source }
            : undefined,
          tags,
          linkedIds,
        });
        if (posTouched) {
          await markPosManuallySet(res.item.id);
        }
        onSaved(res.item, { wasDuplicate: res.wasDuplicate });

        if (keepOpenForNext) {
          // Reset inputs for rapid batch capture while preserving language & status choice
          setTerm('');
          setMeaning('');
          setSentence('');
          setTranslation('');
          setSource('');
          setPosTags([]);
          setPosTouched(false);
          setDraftDetail('');
          setJaMeta(createEmptyMeta('ja') as JaMeta);
          setEnMeta(createEmptyMeta('en') as EnMeta);
          setKoMeta(createEmptyMeta('ko') as KoMeta);
          setLinkedIds([]);
          setManualLangLocked(false);
          setAutoDetectedLang(null);
          termInputRef.current?.focus();
        } else {
          onClose();
        }
      }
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
        aria-label={isEdit ? '编辑词条' : '快速录入生词'}
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-up flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[26px] border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl sm:rounded-3xl"
      >
        {/* iOS grab handle */}
        <div className="flex justify-center pt-2.5 pb-1 sm:hidden">
          <div className="h-1 w-10 rounded-full bg-[var(--border-strong)]" />
        </div>

        {/* Sheet Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <h2 className="font-zh text-[15px] font-semibold text-[var(--text-primary)]">
              {isEdit ? '编辑词条' : '快速录入'}
            </h2>
            {autoDetectedLang && !isEdit && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                <Sparkles className="h-3 w-3 text-amber-400" />
                自动识别为{LANG_CONFIG[autoDetectedLang].zhName}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {!isEdit && (
              <button
                type="button"
                onClick={handlePasteClipboard}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] active:scale-95 hover:text-[var(--text-primary)]"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                粘贴
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] active:scale-95 hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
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
                  onClick={() => handleManualLangSelect(l)}
                  style={
                    active
                      ? {
                          color: c.accentVar,
                          backgroundColor: c.softVar,
                          borderColor: c.borderVar,
                        }
                      : undefined
                  }
                  className={`flex h-9 items-center justify-center gap-1.5 rounded-xl border text-[13px] font-semibold transition active:scale-[0.98] ${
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

          {/* Core Term Input */}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              词条 <span className="text-[var(--text-muted)]">({cfg.zhName})</span>
            </label>
            <input
              ref={termInputRef}
              type="text"
              lang={cfg.htmlLang}
              value={term}
              onChange={(e) => handleTermChange(e.target.value)}
              placeholder={cfg.termPlaceholder}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              className={`${cfg.fontClass} w-full rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-base)] px-3.5 py-3 text-lg font-semibold text-[var(--text-primary)] placeholder:font-normal placeholder:text-[var(--text-muted)] focus:border-[var(--text-secondary)] focus:outline-none`}
            />

            {/* Duplicate Encounter Detection Banner */}
            {duplicateItem && (
              <div className="flex items-start justify-between gap-2 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 font-semibold text-amber-400">
                    <Flame className="h-3.5 w-3.5" />
                    词库已有该词 · 已遭遇 {duplicateItem.encounterCount} 次
                  </div>
                  <p className="text-[var(--text-secondary)]">
                    「{duplicateItem.meaning || '暂无释义'}」— 直接保存将自动
                    <strong className="text-[var(--text-primary)]"> 遭遇次数 +1</strong> 并追加新例句
                  </p>
                </div>
                {onOpenExisting && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenExisting(duplicateItem);
                    }}
                    className="shrink-0 rounded-lg border border-amber-500/35 px-2 py-1 font-medium text-amber-300 hover:bg-amber-500/15"
                  >
                    查看
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Core Meaning Input */}
          <div className="space-y-1.5">
            <label className="flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
              <span>核心释义</span>
              <span className="text-[11px] text-[var(--text-muted)]">
                {status === 'inbox' ? '收件箱模式下可留空稍后补' : '建议填写简洁释义'}
              </span>
            </label>
            <input
              type="text"
              lang="zh-CN"
              value={meaning}
              onChange={(e) => setMeaning(e.target.value)}
              placeholder={cfg.meaningPlaceholder}
              className="font-zh w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 py-2.5 text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--text-secondary)] focus:outline-none"
            />
          </div>

          {/* Destination Status Pills */}
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2">
            <span className="pl-1.5 text-xs font-medium text-[var(--text-secondary)]">存入位置</span>
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'inbox', label: '收件箱' },
                  { id: 'active', label: '正式复习库' },
                  ...(isEdit ? [{ id: 'archived', label: '已斩词' }] : []),
                ] as { id: WordStatus; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStatus(opt.id)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-medium transition ${
                    status === opt.id
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Progressive Disclosure Accordion */}
          <button
            type="button"
            onClick={() => setShowDetails((v) => !v)}
            className="flex w-full items-center justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 px-3.5 py-2.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <span className="flex items-center gap-2">
              <LangBadge lang={lang} size="xs" />
              展开{cfg.zhName}专属字段、语境例句与同源关联
            </span>
            {showDetails ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>

          {showDetails && (
            <div className="animate-fade-in space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/60 p-3.5">
              {/* ============ UNIFIED TWO-LEVEL POS EDITOR (ALL 3 LANGUAGES, MULTI-POS) ============ */}
              <div
                data-testid="pos-editor-section"
                className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    词性分类（支持一词多性）
                  </label>
                  <span className="text-[10px] text-[var(--text-muted)]">
                    粗分 + {cfg.zhName}细分
                  </span>
                </div>

                {/* Current POS chips */}
                {posTags.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5" data-testid="pos-editor-selected-list">
                    {posTags.map((tag, idx) => (
                      <span
                        key={`${tag.coarse}-${tag.detail ?? ''}-${idx}`}
                        data-testid="pos-editor-tag"
                        style={{
                          borderColor: cfg.borderVar,
                          backgroundColor: cfg.softVar,
                          color: cfg.accentVar,
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium"
                      >
                        {formatPosTagLabel(tag)}
                        <button
                          type="button"
                          onClick={() => handleRemovePosTag(idx)}
                          aria-label={`移除词性 ${formatPosTagLabel(tag)}`}
                          data-testid={`pos-remove-btn-${idx}`}
                          className="rounded-full p-0.5 hover:bg-black/15"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    留空保存时将自动根据词条与释义推断词性
                  </p>
                )}

                {/* Step 1: Pick coarse category */}
                <div className="flex flex-wrap gap-1">
                  {POS_COARSE_LIST.map((coarse) => {
                    const selected = draftCoarse === coarse;
                    return (
                      <button
                        key={coarse}
                        type="button"
                        data-testid={`pos-coarse-${coarse}`}
                        onClick={() => {
                          setDraftCoarse(coarse);
                          setDraftDetail('');
                        }}
                        className={`h-7 rounded-lg border px-2.5 text-[11px] font-medium transition ${
                          selected
                            ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {coarse}
                      </button>
                    );
                  })}
                </div>

                {/* Step 2: Language-specific detail presets for chosen coarse */}
                {POS_DETAIL_PRESETS[lang][draftCoarse].length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {POS_DETAIL_PRESETS[lang][draftCoarse].map((preset) => {
                      const active = draftDetail === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          data-testid={`pos-detail-${preset}`}
                          onClick={() => setDraftDetail(active ? '' : preset)}
                          style={
                            active
                              ? {
                                  borderColor: cfg.borderVar,
                                  backgroundColor: cfg.softVar,
                                  color: cfg.accentVar,
                                }
                              : undefined
                          }
                          className={`rounded-lg border px-2 py-1 text-[11px] transition ${
                            active
                              ? 'font-semibold'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {preset}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Step 3: Optional custom detail + Add POS button */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="text"
                    value={draftDetail}
                    onChange={(e) => setDraftDetail(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddPosTag();
                      }
                    }}
                    placeholder="细分标签（可选，点上方快捷项或自定义）"
                    data-testid="pos-detail-input"
                    className="font-zh min-w-[140px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddPosTag}
                    data-testid="pos-add-btn"
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] active:scale-95"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加「{draftDetail.trim() ? `${draftCoarse} / ${draftDetail.trim()}` : draftCoarse}」
                  </button>
                </div>
              </div>

              {/* ============ JAPANESE SPECIFIC FIELDS ============ */}
              {lang === 'ja' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                        假名读音 (Reading)
                      </label>
                      <input
                        type="text"
                        lang="ja"
                        value={jaMeta.reading}
                        onChange={(e) => setJaMeta((p) => ({ ...p, reading: e.target.value }))}
                        placeholder="例：ふんいき"
                        className="font-ja w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--ja-border)] focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                        汉字写法 (纯假名词可留空)
                      </label>
                      <input
                        type="text"
                        lang="ja"
                        value={jaMeta.kanji ?? ''}
                        onChange={(e) => setJaMeta((p) => ({ ...p, kanji: e.target.value }))}
                        placeholder="例：雰囲気"
                        className="font-ja w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--ja-border)] focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Pitch Accent Quick Picker + Live SVG Preview */}
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                      声调核 (Pitch Accent)
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {PITCH_PRESETS.map((p) => {
                        const active = jaMeta.pitchAccent === p;
                        return (
                          <button
                            key={p}
                            type="button"
                            onClick={() =>
                              setJaMeta((prev) => ({ ...prev, pitchAccent: active ? '' : p }))
                            }
                            style={
                              active
                                ? {
                                    borderColor: 'var(--ja-border)',
                                    backgroundColor: 'var(--ja-soft)',
                                    color: 'var(--ja-accent)',
                                  }
                                : undefined
                            }
                            className={`h-8 w-8 rounded-lg border text-sm font-semibold transition ${
                              active
                                ? ''
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {p}
                          </button>
                        );
                      })}
                      <input
                        type="text"
                        value={jaMeta.pitchAccent ?? ''}
                        onChange={(e) => setJaMeta((p) => ({ ...p, pitchAccent: e.target.value }))}
                        placeholder="或输入数字"
                        className="font-mono-tech w-24 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none"
                      />
                    </div>
                    {jaMeta.reading && jaMeta.pitchAccent && (
                      <div className="pt-1">
                        <PitchAccentChart
                          reading={jaMeta.reading}
                          pitchAccent={jaMeta.pitchAccent}
                          compact
                        />
                      </div>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                      对应自/他动词 (可选)
                    </label>
                    <input
                      type="text"
                      lang="ja"
                      value={jaMeta.pairedVerb ?? ''}
                      onChange={(e) => setJaMeta((p) => ({ ...p, pairedVerb: e.target.value }))}
                      placeholder="例：開ける（他）↔ 開く（自）"
                      className="font-ja w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {/* ============ ENGLISH SPECIFIC FIELDS ============ */}
              {lang === 'en' && (
                <div className="space-y-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                      音标 (IPA Phonetic)
                    </label>
                    <input
                      type="text"
                      value={enMeta.phonetic ?? ''}
                      onChange={(e) => setEnMeta((p) => ({ ...p, phonetic: e.target.value }))}
                      placeholder="e.g., /ˈnjuː.ɑːns/"
                      className="font-mono-tech w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--en-border)] focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                      语域 (Register)
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {(Object.keys(EN_REGISTER_LABELS) as NonNullable<EnMeta['register']>[]).map(
                        (reg) => (
                          <button
                            key={reg}
                            type="button"
                            onClick={() => setEnMeta((p) => ({ ...p, register: reg }))}
                            className={`rounded-lg border px-2.5 py-1 text-[11px] transition ${
                              enMeta.register === reg
                                ? 'border-[var(--en-border)] bg-[var(--en-soft)] font-medium text-[var(--en-accent)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {EN_REGISTER_LABELS[reg]}
                          </button>
                        ),
                      )}
                    </div>
                  </div>

                  {/* Collocations chip input */}
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                      核心搭配 / 短语 (Collocations)
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        lang="en"
                        value={collocationInput}
                        onChange={(e) => setCollocationInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addCollocation();
                          }
                        }}
                        placeholder="例：subtle nuance（回车添加）"
                        className="font-en flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={addCollocation}
                        className="inline-flex h-10 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-xs font-medium text-[var(--text-primary)] active:scale-95"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                    {enMeta.collocations.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {enMeta.collocations.map((col) => (
                          <span
                            key={col}
                            lang="en"
                            className="font-en inline-flex items-center gap-1 rounded-lg border border-[var(--en-border)] bg-[var(--en-soft)] px-2 py-1 text-xs text-[var(--en-accent)]"
                          >
                            {col}
                            <button
                              type="button"
                              onClick={() =>
                                setEnMeta((p) => ({
                                  ...p,
                                  collocations: p.collocations.filter((c) => c !== col),
                                }))
                              }
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                      词根 / 近义辨析 / 语境备注
                    </label>
                    <textarea
                      rows={2}
                      value={enMeta.nuance ?? ''}
                      onChange={(e) => setEnMeta((p) => ({ ...p, nuance: e.target.value }))}
                      placeholder="例：比 difference 更侧重细微语感差异"
                      className="font-zh w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {/* ============ KOREAN SPECIFIC FIELDS ============ */}
              {lang === 'ko' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                        实际连音 / 变音读法
                      </label>
                      <input
                        type="text"
                        lang="ko"
                        value={koMeta.actualPronunciation ?? ''}
                        onChange={(e) =>
                          setKoMeta((p) => ({ ...p, actualPronunciation: e.target.value }))
                        }
                        placeholder="例：[궁물] / [약쏘카다]"
                        className="font-ko w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--ko-border)] focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                        对应汉字词 (Hanja)
                      </label>
                      <input
                        type="text"
                        lang="ko"
                        value={koMeta.hanja ?? ''}
                        onChange={(e) => setKoMeta((p) => ({ ...p, hanja: e.target.value }))}
                        placeholder="例：約束 / 雰圍氣"
                        className="font-hanja w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--ko-border)] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                      词干原形 (-다)
                    </label>
                    <input
                      type="text"
                      lang="ko"
                      value={koMeta.baseForm ?? ''}
                      onChange={(e) => setKoMeta((p) => ({ ...p, baseForm: e.target.value }))}
                      placeholder="例：약속하다"
                      className="font-ko w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {/* ============ CONTEXT SENTENCE & CLOZE HELPER ============ */}
              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                    {isEdit ? '追加新语境例句' : '语境例句（支持 {{挖空}} ）'}
                  </label>
                  <button
                    type="button"
                    onClick={handleInsertCloze}
                    className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] active:scale-95"
                  >
                    + 标记 {'{{挖空}}'}
                  </button>
                </div>
                <textarea
                  ref={sentenceRef}
                  rows={2}
                  lang={cfg.htmlLang}
                  value={sentence}
                  onChange={(e) => setSentence(e.target.value)}
                  placeholder={cfg.sentencePlaceholder}
                  className={`${cfg.fontClass} w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none`}
                />
                <input
                  type="text"
                  value={translation}
                  onChange={(e) => setTranslation(e.target.value)}
                  placeholder="可选：句意备注"
                  className="font-zh w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="text"
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                    placeholder="来源（如播客/视频名）"
                    className="font-zh min-w-[130px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none"
                  />
                  {SOURCE_PRESETS.map((src) => (
                    <button
                      key={src}
                      type="button"
                      onClick={() => setSource(src)}
                      className={`rounded-lg px-2 py-1 text-[11px] ${
                        source === src
                          ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]'
                          : 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
                      }`}
                    >
                      {src}
                    </button>
                  ))}
                </div>

                {/* Existing contexts when editing */}
                {isEdit && contexts.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <span className="text-[11px] text-[var(--text-muted)]">
                      已有例句 ({contexts.length})
                    </span>
                    {contexts.map((c) => (
                      <div
                        key={c.id}
                        className="flex items-start justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs"
                      >
                        <span lang={cfg.htmlLang} className={`${cfg.fontClass} flex-1 text-[var(--text-primary)]`}>
                          {c.sentence}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeExistingContext(c.id)}
                          className="text-[var(--text-muted)] hover:text-rose-400"
                          aria-label="删除例句"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* ============ TAGS ============ */}
              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">标签</label>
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
                    placeholder="添加标签，如 高频 / N2 / 职场"
                    className="font-zh flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-sm text-[var(--text-primary)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={addTag}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-xs font-medium text-[var(--text-primary)]"
                  >
                    添加
                  </button>
                </div>
                {tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {tags.map((t) => (
                      <span
                        key={t}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-2 py-0.5 text-xs text-[var(--text-secondary)]"
                      >
                        #{t}
                        <button
                          type="button"
                          onClick={() => setTags((prev) => prev.filter((x) => x !== t))}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Smart Cross-Language Cognate Suggestions (Always visible when matches exist!) */}
          {smartCognates.length > 0 && (
            <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/50 p-3">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                <Link2 className="h-3.5 w-3.5 text-[var(--en-accent)]" />
                <span>发现可能的跨语种同源词（点击双向关联）</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {smartCognates.map(({ item, reason }) => {
                  const linked = linkedIds.includes(item.id);
                  const c = LANG_CONFIG[item.lang];
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => toggleLinkedId(item.id)}
                      style={
                        linked
                          ? {
                              borderColor: c.borderVar,
                              backgroundColor: c.softVar,
                              color: c.accentVar,
                            }
                          : undefined
                      }
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-left text-xs transition active:scale-95 ${
                        linked
                          ? 'font-medium'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
                      }`}
                    >
                      <LangBadge lang={item.lang} size="xs" />
                      <span lang={c.htmlLang} className={`${c.fontClass} font-semibold`}>
                        {item.term}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)]">{reason}</span>
                      {linked && <Check className="h-3.5 w-3.5" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Sticky Bottom Action Bar */}
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 pt-3 pb-safe">
          <div className="flex items-center gap-2 pb-3">
            {!isEdit && (
              <button
                type="button"
                disabled={saving}
                onClick={() => submitForm(true)}
                className="flex h-12 items-center justify-center rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 text-xs font-semibold text-[var(--text-primary)] transition active:scale-[0.98] disabled:opacity-50"
              >
                保存并继续
              </button>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={() => submitForm(false)}
              style={{ backgroundColor: cfg.accentVar }}
              className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl text-[15px] font-semibold text-white shadow-lg transition active:scale-[0.98] disabled:opacity-50"
            >
              {saving
                ? '保存中...'
                : isEdit
                  ? '保存修改'
                  : duplicateItem
                    ? `遭遇 +1（第 ${duplicateItem.encounterCount + 1} 次）`
                    : status === 'inbox'
                      ? '存入收件箱'
                      : '加入正式复习库'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
