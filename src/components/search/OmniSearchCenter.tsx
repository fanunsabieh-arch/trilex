import {
  AlertCircle,
  ArrowLeftRight,
  BookMarked,
  Check,
  Database,
  ExternalLink,
  Flame,
  Inbox,
  Languages,
  Layers,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  Settings2,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  bumpEncounterAndAddContext,
  captureWord,
  type CaptureWordInput,
} from '../../db/database';
import {
  breakdownTextWithAi,
  getExternalDictLinks,
  lookupOnlineDictionary,
  lookupWithAi,
  playDictionaryAudio,
  translateZhWithAi,
  type LookupDirection,
  type LookupResponse,
  type LookupResult,
  type TextBreakdownResult,
  type ZhTranslateAiResult,
} from '../../services/dictionary';
import { speakText } from '../../services/ttsService';
import type {
  AppSettings,
  EnMeta,
  JaMeta,
  KoMeta,
  Lang,
  VocabItem,
  WordStatus,
} from '../../types/vocab';
import {
  detectInputScript,
  EN_REGISTER_LABELS,
  LANG_CONFIG,
  LANG_ORDER,
  looksClearlyChinese,
  normalizeTerm,
} from '../../utils/langUtils';
import { formatPosTagLabel } from '../../utils/posUtils';
import { LangBadge } from '../shared/LangBadge';
import { PitchAccentChart } from '../shared/PitchAccentChart';
import { SpeakButton } from '../shared/SpeakButton';

interface OmniSearchCenterProps {
  query: string;
  lang: Lang;
  autoDetectedLang: Lang | null;
  isComposing?: boolean;
  submitCounter: number; // Incremented on Enter press to bypass debounce
  allItems: VocabItem[];
  settings: AppSettings;
  onChangeLang: (lang: Lang) => void;
  onOpenDetail: (item: VocabItem) => void;
  onManualCapture: (prefill: Partial<CaptureWordInput>) => void;
  onOpenAiSettings: () => void;
  onClose: () => void;
  onNotify: (text: string, tone?: 'info' | 'success' | 'warning') => void;
  onDataChanged: () => void;
}

const STATUS_ZH: Record<WordStatus, string> = {
  inbox: '收件箱',
  active: '正式复习库',
  archived: '已斩词归档',
};

export function OmniSearchCenter({
  query,
  lang,
  autoDetectedLang,
  isComposing = false,
  submitCounter,
  allItems,
  settings,
  onChangeLang,
  onOpenDetail,
  onManualCapture,
  onOpenAiSettings,
  onClose,
  onNotify,
  onDataChanged,
}: OmniSearchCenterProps) {
  const trimmedQuery = query.trim();

  // Optional user override for Hanzi/Kanji direction when target lang is Japanese
  const [jaDirOverride, setJaDirOverride] = useState<{
    query: string;
    dir: LookupDirection;
  } | null>(null);

  const inputScript = detectInputScript(trimmedQuery);
  const activeJaOverride = jaDirOverride?.query === trimmedQuery ? jaDirOverride.dir : null;
  const requestedDirection: LookupDirection | 'auto' =
    inputScript === 'hanzi'
      ? lang === 'en' || lang === 'ko'
        ? 'zh-to-foreign'
        : activeJaOverride ?? 'auto'
      : 'foreign-to-zh';

  const currentLookupKey = trimmedQuery ? `${trimmedQuery}|${lang}|${requestedDirection}` : '';

  // Online lookup state (tracks settledKey so debounce/in-flight transitions never flash "未命中")
  const [lookupState, setLookupState] = useState<{
    loading: boolean;
    settledKey: string | null;
    response: LookupResponse | null;
    error: string | null;
  }>({ loading: false, settledKey: null, response: null, error: null });

  const isCurrentSettled = Boolean(trimmedQuery) && lookupState.settledKey === currentLookupKey;
  const isQuerying = Boolean(trimmedQuery) && (lookupState.loading || !isCurrentSettled);
  const currentResponse = isCurrentSettled ? lookupState.response : null;
  const currentLookupError = isCurrentSettled ? lookupState.error : null;

  const effectiveDirection: LookupDirection =
    requestedDirection === 'zh-to-foreign'
      ? 'zh-to-foreign'
      : requestedDirection === 'foreign-to-zh'
        ? 'foreign-to-zh'
        : currentResponse
          ? currentResponse.direction
          : looksClearlyChinese(trimmedQuery)
            ? 'zh-to-foreign'
            : 'foreign-to-zh';
  const isReverseZh = effectiveDirection === 'zh-to-foreign';

  // AI deep parse, sentence breakdown & ZH->Foreign idiomatic translation state (always manual trigger)
  const [aiState, setAiState] = useState<{
    loading: boolean;
    mode: 'single' | 'breakdown' | 'zh-translate' | null;
    result: LookupResult | null;
    breakdown: TextBreakdownResult | null;
    zhTranslate: ZhTranslateAiResult | null;
    error: string | null;
    needsConfig: boolean;
  }>({
    loading: false,
    mode: null,
    result: null,
    breakdown: null,
    zhTranslate: null,
    error: null,
    needsConfig: false,
  });
  const [bulkSavingAi, setBulkSavingAi] = useState(false);

  // Per-card quick context inputs and saved status
  const [encounterContext, setEncounterContext] = useState('');
  const [bumpingId, setBumpingId] = useState<string | null>(null);
  const [cardContextMap, setCardContextMap] = useState<Record<string, string>>({});
  const [savedCardMap, setSavedCardMap] = useState<Record<string, 'inbox' | 'active'>>({});
  const [playingId, setPlayingId] = useState<string | null>(null);

  const requestIdRef = useRef(0);

  // Layer 1: Instant local IndexedDB matches (exact same-lang match + related matches)
  const { exactMatch, relatedMatches } = useMemo(() => {
    if (!trimmedQuery) {
      return { exactMatch: null as VocabItem | null, relatedMatches: [] as VocabItem[] };
    }
    const norm = normalizeTerm(trimmedQuery, lang);
    const lowerQ = trimmedQuery.toLowerCase();

    let exact: VocabItem | null = null;
    const related: VocabItem[] = [];

    for (const item of allItems) {
      const sameLang = item.lang === lang;
      const isExact =
        sameLang &&
        (normalizeTerm(item.term, lang) === norm ||
          (lang === 'ja' &&
            ((item.meta as JaMeta).kanji
              ? normalizeTerm((item.meta as JaMeta).kanji!, 'ja') === norm
              : false) ||
            ((item.meta as JaMeta).reading
              ? normalizeTerm((item.meta as JaMeta).reading, 'ja') === norm
              : false)) ||
          (lang === 'ko' &&
            (item.meta as KoMeta).baseForm
              ? normalizeTerm((item.meta as KoMeta).baseForm!, 'ko') === norm
              : false));

      if (isExact && !exact) {
        exact = item;
        continue;
      }

      const matchesPartial =
        item.term.toLowerCase().includes(lowerQ) ||
        item.meaning.toLowerCase().includes(lowerQ) ||
        (item.lang === 'ja' && (item.meta as JaMeta).reading?.toLowerCase().includes(lowerQ)) ||
        (item.lang === 'ko' && (item.meta as KoMeta).hanja?.toLowerCase().includes(lowerQ));

      if (matchesPartial) {
        related.push(item);
      }
    }

    // Prioritize matches in the currently selected target language (especially helpful for ZH -> Foreign meaning hits)
    related.sort((a, b) => Number(b.lang === lang) - Number(a.lang === lang));

    return { exactMatch: exact, relatedMatches: related.slice(0, 4) };
  }, [trimmedQuery, lang, allItems]);

  // Also check if a dictionary lemma (e.g. 食べる from 食べなかった) already exists in local vault!
  const lemmaMatch = useMemo(() => {
    if (exactMatch || !currentResponse?.results[0]) return null;
    const topTerm = currentResponse.results[0].term;
    const norm = normalizeTerm(topTerm, lang);
    return (
      allItems.find(
        (i) =>
          i.lang === lang &&
          (normalizeTerm(i.term, lang) === norm ||
            (lang === 'ja' &&
              (i.meta as JaMeta).kanji &&
              normalizeTerm((i.meta as JaMeta).kanji!, 'ja') === norm)),
      ) ?? null
    );
  }, [exactMatch, currentResponse, allItems, lang]);

  const primaryLocalHit = exactMatch ?? lemmaMatch;
  const visibleRelatedMatches = useMemo(
    () =>
      primaryLocalHit
        ? relatedMatches.filter((m) => m.id !== primaryLocalHit.id)
        : relatedMatches,
    [primaryLocalHit, relatedMatches],
  );

  // Layer 2: Debounced online multi-source lookup (pauses while Pinyin/Romaji IME is composing Latin letters)
  useEffect(() => {
    if (!trimmedQuery) {
      requestIdRef.current += 1;
      return;
    }

    if (isComposing && inputScript === 'en') {
      requestIdRef.current += 1;
      return;
    }

    const reqId = ++requestIdRef.current;
    const delayMs = submitCounter > 0 ? 0 : 500;
    const targetKey = `${trimmedQuery}|${lang}|${requestedDirection}`;

    const timer = window.setTimeout(async () => {
      setLookupState((prev) => ({
        loading: true,
        settledKey: prev.settledKey === targetKey ? prev.settledKey : null,
        response: prev.settledKey === targetKey ? prev.response : null,
        error: null,
      }));
      setAiState({
        loading: false,
        mode: null,
        result: null,
        breakdown: null,
        zhTranslate: null,
        error: null,
        needsConfig: false,
      });

      try {
        const res = await lookupOnlineDictionary(trimmedQuery, lang, {
          krdictApiKey: settings.krdictApiKey,
          dictProxyBaseUrl: settings.dictProxyBaseUrl,
          direction: requestedDirection,
        });
        if (requestIdRef.current !== reqId) return;
        setLookupState({ loading: false, settledKey: targetKey, response: res, error: null });
      } catch (err) {
        if (requestIdRef.current !== reqId) return;
        setLookupState({
          loading: false,
          settledKey: targetKey,
          response: null,
          error: (err as Error).message || '在线词典暂时不可用',
        });
      }
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [trimmedQuery, lang, requestedDirection, isComposing, inputScript, submitCounter, settings.krdictApiKey, settings.dictProxyBaseUrl]);

  const handleForceRefresh = async () => {
    if (!trimmedQuery) return;
    const reqId = ++requestIdRef.current;
    const targetKey = `${trimmedQuery}|${lang}|${requestedDirection}`;
    setLookupState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const res = await lookupOnlineDictionary(trimmedQuery, lang, {
        krdictApiKey: settings.krdictApiKey,
        dictProxyBaseUrl: settings.dictProxyBaseUrl,
        direction: requestedDirection,
        bypassCache: true,
      });
      if (requestIdRef.current !== reqId) return;
      setLookupState({ loading: false, settledKey: targetKey, response: res, error: null });
    } catch (err) {
      if (requestIdRef.current !== reqId) return;
      setLookupState({
        loading: false,
        settledKey: targetKey,
        response: null,
        error: String(err),
      });
    }
  };

  const handleAiDeepLookup = async () => {
    if (!trimmedQuery) return;
    if (!settings.aiApiKey?.trim()) {
      setAiState({
        loading: false,
        mode: 'single',
        result: null,
        breakdown: null,
        zhTranslate: null,
        error: null,
        needsConfig: true,
      });
      return;
    }
    setAiState({
      loading: true,
      mode: 'single',
      result: null,
      breakdown: null,
      zhTranslate: null,
      error: null,
      needsConfig: false,
    });
    try {
      const result = await lookupWithAi(trimmedQuery, lang, settings);
      setAiState({
        loading: false,
        mode: 'single',
        result,
        breakdown: null,
        zhTranslate: null,
        error: null,
        needsConfig: false,
      });
    } catch (err) {
      setAiState({
        loading: false,
        mode: 'single',
        result: null,
        breakdown: null,
        zhTranslate: null,
        error: (err as Error).message || 'AI 解析失败',
        needsConfig: false,
      });
    }
  };

  const handleSentenceBreakdown = async () => {
    if (!trimmedQuery) return;
    if (!settings.aiApiKey?.trim()) {
      setAiState({
        loading: false,
        mode: 'breakdown',
        result: null,
        breakdown: null,
        zhTranslate: null,
        error: null,
        needsConfig: true,
      });
      return;
    }
    setAiState({
      loading: true,
      mode: 'breakdown',
      result: null,
      breakdown: null,
      zhTranslate: null,
      error: null,
      needsConfig: false,
    });
    try {
      const breakdown = await breakdownTextWithAi(trimmedQuery, lang, settings, {
        maxItems: 5,
        sourceName: '原句拆解',
      });
      setAiState({
        loading: false,
        mode: 'breakdown',
        result: null,
        breakdown,
        zhTranslate: null,
        error: null,
        needsConfig: false,
      });
    } catch (err) {
      setAiState({
        loading: false,
        mode: 'breakdown',
        result: null,
        breakdown: null,
        zhTranslate: null,
        error: (err as Error).message || '整句拆解失败',
        needsConfig: false,
      });
    }
  };

  const handleAiZhTranslate = async () => {
    if (!trimmedQuery) return;
    if (!settings.aiApiKey?.trim()) {
      setAiState({
        loading: false,
        mode: 'zh-translate',
        result: null,
        breakdown: null,
        zhTranslate: null,
        error: null,
        needsConfig: true,
      });
      return;
    }
    setAiState({
      loading: true,
      mode: 'zh-translate',
      result: null,
      breakdown: null,
      zhTranslate: null,
      error: null,
      needsConfig: false,
    });
    try {
      const zhTranslate = await translateZhWithAi(trimmedQuery, lang, settings);
      setAiState({
        loading: false,
        mode: 'zh-translate',
        result: null,
        breakdown: null,
        zhTranslate,
        error: null,
        needsConfig: false,
      });
    } catch (err) {
      setAiState({
        loading: false,
        mode: 'zh-translate',
        result: null,
        breakdown: null,
        zhTranslate: null,
        error: (err as Error).message || 'AI 地道译词失败',
        needsConfig: false,
      });
    }
  };

  const handleSaveAllAiItems = async (items: LookupResult[], defaultTag: string) => {
    if (items.length === 0) return;
    setBulkSavingAi(true);
    let savedNew = 0;
    let bumped = 0;
    try {
      const updatedMap: Record<string, 'inbox' | 'active'> = {};
      for (const item of items) {
        if (savedCardMap[item.id]) continue;
        const ex = item.examples[0];
        const res = await captureWord({
          lang: item.lang,
          term: item.term,
          meaning: item.meaning || item.secondaryMeanings?.[0] || '',
          status: 'inbox',
          meta: item.meta,
          pos: item.pos,
          context: ex
            ? { sentence: ex.sentence, translation: ex.translation, source: ex.source }
            : undefined,
          tags: [defaultTag],
        });
        updatedMap[item.id] = 'inbox';
        if (res.wasDuplicate) bumped += 1;
        else savedNew += 1;
      }
      setSavedCardMap((prev) => ({ ...prev, ...updatedMap }));
      onDataChanged();
      onNotify(
        bumped > 0
          ? `已批量收入 ${savedNew} 词至收件箱，${bumped} 个已有词遭遇 +1`
          : `已将 ${savedNew} 个推荐表达全部收入收件箱`,
        'success',
      );
    } finally {
      setBulkSavingAi(false);
    }
  };

  const handleEncounterBump = async (item: VocabItem) => {
    setBumpingId(item.id);
    try {
      const updated = await bumpEncounterAndAddContext(
        item.id,
        encounterContext.trim() ? { sentence: encounterContext.trim() } : undefined,
      );
      if (updated) {
        setEncounterContext('');
        onDataChanged();
        onNotify(
          encounterContext.trim()
            ? `「${updated.term}」遭遇 +1（第 ${updated.encounterCount} 次）并已追加新例句`
            : `「${updated.term}」遭遇 +1（第 ${updated.encounterCount} 次）`,
          'success',
        );
      }
    } finally {
      setBumpingId(null);
    }
  };

  const handleQuickSaveResult = async (result: LookupResult, targetStatus: 'inbox' | 'active') => {
    const customSentence = cardContextMap[result.id]?.trim();
    const fallbackExample = result.examples[0];
    const contextToSave = customSentence
      ? { sentence: customSentence }
      : fallbackExample
        ? {
            sentence: fallbackExample.sentence,
            translation: fallbackExample.translation,
            source: fallbackExample.source,
          }
        : undefined;

    const tags = (result.badges ?? [])
      .filter((b) => !b.startsWith('AI') && !b.includes('→'))
      .slice(0, 3);

    const saved = await captureWord({
      lang: result.lang,
      term: result.term,
      meaning: result.meaning || result.secondaryMeanings?.[0] || '',
      status: targetStatus,
      meta: result.meta,
      pos: result.pos,
      context: contextToSave,
      tags,
    });

    setSavedCardMap((prev) => ({ ...prev, [result.id]: targetStatus }));
    onDataChanged();

    if (saved.wasDuplicate) {
      onNotify(`「${saved.item.term}」已在词库中，已自动遭遇 +1（第 ${saved.item.encounterCount} 次）`, 'success');
    } else {
      onNotify(
        `已将「${saved.item.term}」${targetStatus === 'inbox' ? '收入收件箱' : '直接加入复习库'}`,
        'success',
      );
    }
  };

  const handleEditResultBeforeSave = (result: LookupResult) => {
    const customSentence = cardContextMap[result.id]?.trim();
    const ex = result.examples[0];
    onManualCapture({
      lang: result.lang,
      term: result.term,
      meaning: result.meaning || result.secondaryMeanings?.[0] || '',
      status: settings.defaultCaptureStatus,
      meta: result.meta,
      pos: result.pos,
      context: customSentence
        ? { sentence: customSentence }
        : ex
          ? { sentence: ex.sentence, translation: ex.translation, source: ex.source }
          : undefined,
      tags: (result.badges ?? [])
        .filter((b) => !b.startsWith('AI') && !b.includes('→'))
        .slice(0, 3),
    });
  };

  const handlePlayAudio = (result: LookupResult) => {
    setPlayingId(result.id);
    playDictionaryAudio(result.audioUrls, result.term, result.lang, settings.speechRate, {
      onStart: () => setPlayingId(result.id),
      onEnd: () => setPlayingId((cur) => (cur === result.id ? null : cur)),
      onWarning: (msg) => {
        setPlayingId(null);
        onNotify(msg, 'warning');
      },
    });
  };

  const cfg = LANG_CONFIG[lang];
  const externalLinks = trimmedQuery
    ? getExternalDictLinks(lang, trimmedQuery, effectiveDirection)
    : [];

  const onlineResults = useMemo(
    () => currentResponse?.results ?? [],
    [currentResponse],
  );
  const looksComplexOrSentence =
    trimmedQuery.length >= 12 ||
    /[。！？.!?,，]/.test(trimmedQuery) ||
    (lang === 'en' && trimmedQuery.split(/\s+/).length >= 3) ||
    (lang === 'ja' && /なかった|ました|ている|させて|られ/.test(trimmedQuery));
  const shouldHighlightAi =
    Boolean(trimmedQuery) &&
    !isQuerying &&
    (onlineResults.length === 0 || looksComplexOrSentence);

  const displayedResults = useMemo(() => {
    const list: LookupResult[] = [];
    if (aiState.zhTranslate?.items) {
      for (const item of aiState.zhTranslate.items) list.push(item);
    }
    if (aiState.breakdown?.items) {
      for (const item of aiState.breakdown.items) list.push(item);
    }
    if (aiState.result) list.push(aiState.result);
    for (const r of onlineResults) list.push(r);
    return list;
  }, [aiState.zhTranslate, aiState.breakdown, aiState.result, onlineResults]);

  const looksLikeSentence =
    trimmedQuery.length >= 10 ||
    /[。！？.!?,，\n]/.test(trimmedQuery) ||
    (lang === 'en' && trimmedQuery.split(/\s+/).length >= 3);

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-50 flex flex-col bg-[var(--bg-base)]/98 backdrop-blur-xl transition-[top] duration-250 ease-out animate-fade-in"
      style={{ top: 'var(--omni-header-height, 64px)' }}
    >
      <div className="scroll-touch flex-1 overflow-y-auto overscroll-y-contain">
        <div className="mx-auto max-w-2xl space-y-4 px-4 pt-3 pb-10">
          {/* Language Switcher (acts as Target Language in ZH -> Foreign mode) + Manual Capture Shortcut */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
              {LANG_ORDER.map((l) => {
                const c = LANG_CONFIG[l];
                const active = lang === l;
                return (
                  <button
                    key={l}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onChangeLang(l)}
                    style={
                      active
                        ? {
                            backgroundColor: c.softVar,
                            borderColor: c.borderVar,
                            color: c.accentVar,
                          }
                        : undefined
                    }
                    className={`h-7 whitespace-nowrap rounded-lg border px-2.5 text-xs font-semibold transition ${
                      active
                        ? ''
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

            <div className="flex shrink-0 items-center gap-2">
              {autoDetectedLang && trimmedQuery && (
                <span className="hidden items-center gap-1 text-[11px] text-[var(--text-muted)] sm:inline-flex">
                  <Sparkles className="h-3 w-3 text-amber-400" />
                  自动识别为{LANG_CONFIG[autoDetectedLang].zhName}
                </span>
              )}
              <button
                type="button"
                onClick={() =>
                  onManualCapture(
                    isReverseZh
                      ? {
                          lang,
                          meaning: trimmedQuery,
                          status: settings.defaultCaptureStatus,
                        }
                      : {
                          lang,
                          term: trimmedQuery,
                          status: settings.defaultCaptureStatus,
                        },
                  )
                }
                className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] active:scale-95 hover:text-[var(--text-primary)]"
              >
                <Plus className="h-3.5 w-3.5" />
                手动录入
              </button>
            </div>
          </div>

          {/* Empty State Hints */}
          {!trimmedQuery ? (
            <div className="space-y-4 pt-2">
              <div className="rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 text-center">
                <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <Search className="h-5 w-5" />
                </div>
                <p className="font-zh text-sm font-semibold text-[var(--text-primary)]">
                  双向查词 + 搜词库一体化中心
                </p>
                <p className="font-zh mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  输入外文自动识别语种（外 → 中），输入中文则按上方选中的目标语种即时译出地道日/英/韩表达（中 → 外），全部支持一键收入生词本。
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                  <span className="rounded-lg bg-[var(--bg-elevated)] px-2 py-1">外→中：nuance / 曖昧 / 약속</span>
                  <span className="rounded-lg bg-[var(--bg-elevated)] px-2 py-1">中→外：尴尬 / 顺其自然 / 好久不见</span>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* ================= LAYER 1: LOCAL VAULT HIT ================= */}
              {(primaryLocalHit || visibleRelatedMatches.length > 0) && (
                <section aria-label="我的词库命中" className="space-y-2.5">
                  <div className="flex items-center gap-1.5 px-0.5 text-xs font-semibold text-[var(--text-secondary)]">
                    <Database className="h-3.5 w-3.5 text-amber-400" />
                    <span>我的词库命中</span>
                  </div>

                  {primaryLocalHit && (
                    <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5">
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-amber-400">
                            <Flame className="h-3.5 w-3.5" />
                            <span>
                              已在词库中 · 遭遇 {primaryLocalHit.encounterCount} 次 ·{' '}
                              {STATUS_ZH[primaryLocalHit.status]}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-baseline gap-2">
                            <LangBadge lang={primaryLocalHit.lang} size="xs" />
                            <span
                              lang={LANG_CONFIG[primaryLocalHit.lang].htmlLang}
                              className={`${LANG_CONFIG[primaryLocalHit.lang].fontClass} text-lg font-bold text-[var(--text-primary)]`}
                            >
                              {primaryLocalHit.term}
                            </span>
                            {primaryLocalHit.lang === 'ja' &&
                              (primaryLocalHit.meta as JaMeta).reading && (
                                <span lang="ja" className="font-ja text-xs text-[var(--text-secondary)]">
                                  {(primaryLocalHit.meta as JaMeta).reading}
                                </span>
                              )}
                            {primaryLocalHit.lang === 'en' &&
                              (primaryLocalHit.meta as EnMeta).phonetic && (
                                <span className="font-mono-tech text-xs text-[var(--text-secondary)]">
                                  {(primaryLocalHit.meta as EnMeta).phonetic}
                                </span>
                              )}
                            {primaryLocalHit.lang === 'ko' &&
                              (primaryLocalHit.meta as KoMeta).hanja && (
                                <span className="font-hanja text-xs text-[var(--text-secondary)]">
                                  {(primaryLocalHit.meta as KoMeta).hanja}
                                </span>
                              )}
                          </div>
                          <p className="font-zh text-sm text-[var(--text-primary)]">
                            {primaryLocalHit.meaning || '（待补充释义）'}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <SpeakButton
                            text={primaryLocalHit.term}
                            lang={primaryLocalHit.lang}
                            rate={settings.speechRate}
                            size="sm"
                            onWarning={(m) => onNotify(m, 'warning')}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenDetail(primaryLocalHit);
                            }}
                            className="h-8 rounded-xl border border-amber-500/35 bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] active:scale-95"
                          >
                            详情
                          </button>
                        </div>
                      </div>

                      {/* Quick Encounter +1 & Optional Context Sentence */}
                      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                        <input
                          type="text"
                          lang={LANG_CONFIG[primaryLocalHit.lang].htmlLang}
                          value={encounterContext}
                          onChange={(e) => setEncounterContext(e.target.value)}
                          placeholder="可选：顺手贴一句本次遇到的原句（支持 {{挖空}}）"
                          className={`${LANG_CONFIG[primaryLocalHit.lang].fontClass} flex-1 rounded-xl border border-amber-500/30 bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none`}
                        />
                        <button
                          type="button"
                          disabled={bumpingId === primaryLocalHit.id}
                          onClick={() => handleEncounterBump(primaryLocalHit)}
                          className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-3.5 text-xs font-bold text-zinc-950 transition active:scale-95 disabled:opacity-60"
                        >
                          <Flame className="h-3.5 w-3.5" />
                          {encounterContext.trim() ? '遭遇 +1 并追加例句' : '遭遇次数 +1'}
                        </button>
                      </div>
                    </div>
                  )}

                  {visibleRelatedMatches.length > 0 && (
                    <div className="space-y-1.5">
                      {visibleRelatedMatches.map((item) => {
                        const c = LANG_CONFIG[item.lang];
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenDetail(item);
                            }}
                            className="flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left transition active:scale-[0.99] hover:border-[var(--border-strong)]"
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <LangBadge lang={item.lang} size="xs" />
                              <span
                                lang={c.htmlLang}
                                className={`${c.fontClass} max-w-[46%] shrink-0 truncate text-sm font-semibold text-[var(--text-primary)]`}
                              >
                                {item.term}
                              </span>
                              <span className="font-zh min-w-0 flex-1 truncate text-xs text-[var(--text-secondary)]">
                                {item.meaning}
                              </span>
                            </div>
                            <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                              {STATUS_ZH[item.status]} · ×{item.encounterCount}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}

              {/* ================= LAYER 2: ONLINE DICTIONARY & AI ================= */}
              <section aria-label="在线词典查询结果" className="space-y-3">
                {/* Online Lookup Header & AI Deep Parse Action */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                    <BookMarked className="h-3.5 w-3.5 shrink-0" style={{ color: cfg.accentVar }} />
                    <span className="whitespace-nowrap">
                      {isReverseZh ? `中 → ${cfg.zhName}` : `在线词典（${cfg.zhName}）`}
                    </span>
                    {inputScript === 'hanzi' && lang === 'ja' && (
                      <button
                        type="button"
                        onClick={() =>
                          setJaDirOverride({
                            query: trimmedQuery,
                            dir: isReverseZh ? 'foreign-to-zh' : 'zh-to-foreign',
                          })
                        }
                        title="汉字词条可在「中译日」与「日语查词」之间一键切换"
                        style={
                          isReverseZh
                            ? {
                                backgroundColor: cfg.softVar,
                                borderColor: cfg.borderVar,
                                color: cfg.accentVar,
                              }
                            : undefined
                        }
                        className={`inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-lg border px-2 text-[10px] font-semibold transition active:scale-95 ${
                          isReverseZh
                            ? ''
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <ArrowLeftRight className="h-2.5 w-2.5" />
                        {isReverseZh ? '切日译中' : '切中译日'}
                      </button>
                    )}
                    {currentResponse?.fromCache && (
                      <span className="rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                        缓存
                      </span>
                    )}
                    {!isQuerying && currentResponse && (
                      <button
                        type="button"
                        onClick={handleForceRefresh}
                        aria-label="强制刷新在线词典"
                        className="rounded-md p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        <RefreshCw className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {isReverseZh ? (
                      <button
                        type="button"
                        disabled={aiState.loading}
                        onClick={handleAiZhTranslate}
                        className={`inline-flex h-8 items-center gap-1 rounded-xl border px-2.5 text-xs font-semibold transition active:scale-95 disabled:opacity-60 ${
                          shouldHighlightAi
                            ? 'border-violet-400/55 bg-violet-500/18 text-violet-300 shadow-sm'
                            : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
                        }`}
                      >
                        {aiState.loading && aiState.mode === 'zh-translate' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5 text-violet-400" />
                        )}
                        {aiState.loading && aiState.mode === 'zh-translate'
                          ? '翻译中...'
                          : 'AI 地道译词'}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={aiState.loading}
                          onClick={handleSentenceBreakdown}
                          className={`inline-flex h-8 items-center gap-1 rounded-xl border px-2.5 text-xs font-semibold transition active:scale-95 disabled:opacity-60 ${
                            looksLikeSentence
                              ? 'border-violet-400/60 bg-violet-500/20 text-violet-200 shadow-sm'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {aiState.loading && aiState.mode === 'breakdown' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Scissors className="h-3.5 w-3.5 text-violet-400" />
                          )}
                          {aiState.loading && aiState.mode === 'breakdown' ? '拆解中...' : '拆解整句'}
                        </button>

                        <button
                          type="button"
                          disabled={aiState.loading}
                          onClick={handleAiDeepLookup}
                          className={`inline-flex h-8 items-center gap-1 rounded-xl border px-2.5 text-xs font-semibold transition active:scale-95 disabled:opacity-60 ${
                            shouldHighlightAi && !looksLikeSentence
                              ? 'border-violet-400/55 bg-violet-500/18 text-violet-300 shadow-sm'
                              : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
                          }`}
                        >
                          {aiState.loading && aiState.mode === 'single' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="h-3.5 w-3.5 text-violet-400" />
                          )}
                          {aiState.loading && aiState.mode === 'single' ? '解析中...' : 'AI 深度解析'}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Source Health Badges */}
                {currentResponse && currentResponse.sourceStatuses.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 px-0.5 text-[11px]">
                    {currentResponse.sourceStatuses.map((s) => (
                      <span
                        key={s.name}
                        title={s.error}
                        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 ${
                          s.ok
                            ? 'bg-emerald-500/10 text-emerald-400'
                            : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            s.ok ? 'bg-emerald-400' : 'bg-amber-400/70'
                          }`}
                        />
                        {s.name}
                        {!s.ok &&
                          (s.error && !s.error.startsWith('Error') && s.error.length <= 14
                            ? ` (${s.error})`
                            : ' (已降级)')}
                      </span>
                    ))}
                  </div>
                )}

                {/* AI Config Needed Prompt */}
                {aiState.needsConfig && (
                  <div className="flex items-center justify-between gap-2.5 rounded-2xl border border-violet-500/35 bg-violet-500/10 px-3.5 py-3 text-xs">
                    <div className="space-y-0.5">
                      <p className="font-semibold text-violet-300">尚未配置 AI API Key（BYOK）</p>
                      <p className="text-[var(--text-secondary)]">
                        填写任意 OpenAI 兼容接口 Key（如 OpenAI / DeepSeek / OpenRouter），即可解析整句、活用变形与语感辨析。
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenAiSettings();
                      }}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-xl bg-violet-500 px-3 font-semibold text-white active:scale-95"
                    >
                      <Settings2 className="h-3.5 w-3.5" />
                      去配置
                    </button>
                  </div>
                )}

                {aiState.error && (
                  <div className="flex items-start gap-2 rounded-2xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{aiState.error}</span>
                  </div>
                )}

                {/* ZH -> Foreign AI Idiomatic Translation Banner */}
                {aiState.zhTranslate && (
                  <div className="animate-fade-in space-y-2.5 rounded-2xl border border-violet-400/45 bg-violet-500/10 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-300">
                        <Languages className="h-3.5 w-3.5" />
                        AI 地道译词 · 推荐 {aiState.zhTranslate.items.length} 个{cfg.zhName}表达
                      </span>
                      {aiState.zhTranslate.items.length > 0 && (
                        <button
                          type="button"
                          disabled={bulkSavingAi}
                          onClick={() =>
                            handleSaveAllAiItems(aiState.zhTranslate!.items, `中译${cfg.shortLabel}`)
                          }
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-violet-500 px-2.5 text-[11px] font-semibold text-white active:scale-95 disabled:opacity-60"
                        >
                          <Inbox className="h-3 w-3" />
                          全部收入收件箱
                        </button>
                      )}
                    </div>
                    {aiState.zhTranslate.naturalSentence && (
                      <div className="flex items-start justify-between gap-2.5 rounded-xl border border-violet-400/25 bg-[var(--bg-surface)]/80 px-3 py-2.5">
                        <div className="min-w-0 flex-1 space-y-1">
                          <p
                            lang={cfg.htmlLang}
                            className={`${cfg.fontClass} text-sm font-semibold leading-relaxed text-[var(--text-primary)]`}
                          >
                            {aiState.zhTranslate.naturalSentence}
                          </p>
                          {aiState.zhTranslate.naturalSentenceReading && (
                            <p
                              lang={cfg.htmlLang}
                              className={`${cfg.fontClass} text-xs text-[var(--text-secondary)]`}
                            >
                              {aiState.zhTranslate.naturalSentenceReading}
                            </p>
                          )}
                        </div>
                        <SpeakButton
                          text={aiState.zhTranslate.naturalSentence}
                          lang={lang}
                          rate={settings.speechRate}
                          size="sm"
                          onWarning={(m) => onNotify(m, 'warning')}
                        />
                      </div>
                    )}
                    {aiState.zhTranslate.usageNote && (
                      <p className="font-zh text-xs leading-relaxed text-[var(--text-secondary)]">
                        💡 {aiState.zhTranslate.usageNote}
                      </p>
                    )}
                  </div>
                )}

                {/* Sentence / Paragraph Breakdown Summary Banner */}
                {aiState.breakdown && (
                  <div className="animate-fade-in space-y-2.5 rounded-2xl border border-violet-400/45 bg-violet-500/10 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-300">
                        <Scissors className="h-3.5 w-3.5" />
                        整句精解 · 提炼出 {aiState.breakdown.items.length} 个核心表达
                      </span>
                      {aiState.breakdown.items.length > 0 && (
                        <button
                          type="button"
                          disabled={bulkSavingAi}
                          onClick={() =>
                            handleSaveAllAiItems(aiState.breakdown!.items, '原句拆解')
                          }
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-violet-500 px-2.5 text-[11px] font-semibold text-white active:scale-95 disabled:opacity-60"
                        >
                          <Inbox className="h-3 w-3" />
                          全部收入收件箱
                        </button>
                      )}
                    </div>
                    {aiState.breakdown.translation && (
                      <p className="font-zh text-sm font-medium leading-relaxed text-[var(--text-primary)]">
                        {aiState.breakdown.translation}
                      </p>
                    )}
                    {aiState.breakdown.grammarNote && (
                      <p className="font-zh text-xs leading-relaxed text-[var(--text-secondary)]">
                        💡 {aiState.breakdown.grammarNote}
                      </p>
                    )}
                  </div>
                )}

                {/* Loading Skeleton (covers both debounce & network fetch so "未命中" never flashes) */}
                {isQuerying && displayedResults.length === 0 && (
                  <div className="flex items-center justify-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-10 text-xs text-[var(--text-secondary)]">
                    <Loader2 className="h-4 w-4 animate-spin" style={{ color: cfg.accentVar }} />
                    <span>
                      {isReverseZh
                        ? `正在并行查询「${trimmedQuery}」的${cfg.zhName}表达与例句...`
                        : `正在并行查询 ${cfg.zhName} 词典与例句...`}
                    </span>
                  </div>
                )}

                {/* Lookup Result Cards */}
                {displayedResults.length > 0 ? (
                  <div className="space-y-3">
                    {displayedResults.map((res) => {
                      const rc = LANG_CONFIG[res.lang];
                      const savedAs = savedCardMap[res.id];
                      const ctxVal = cardContextMap[res.id] ?? '';

                      return (
                        <div
                          key={res.id}
                          className={`rounded-2xl border p-4 transition ${
                            res.isAi
                              ? 'border-violet-500/40 bg-violet-500/[0.06]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                          }`}
                        >
                          {/* Top Row: Term + Audio + Badges */}
                          <div className="flex items-start justify-between gap-2.5">
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-baseline gap-2">
                                <span
                                  lang={rc.htmlLang}
                                  className={`${rc.fontClass} text-2xl font-bold tracking-tight text-[var(--text-primary)]`}
                                >
                                  {res.term}
                                </span>
                                {res.lang === 'en' && (res.meta as EnMeta).phonetic && (
                                  <span className="font-mono-tech text-xs text-[var(--text-secondary)]">
                                    {(res.meta as EnMeta).phonetic}
                                  </span>
                                )}
                                {res.badges?.map((b) => (
                                  <span
                                    key={b}
                                    className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                                      res.isAi
                                        ? 'bg-violet-500/20 text-violet-300'
                                        : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                                    }`}
                                  >
                                    {b}
                                  </span>
                                ))}
                              </div>

                              {/* Language-specific structured metadata */}
                              {res.lang === 'ja' && (() => {
                                const m = res.meta as JaMeta;
                                return (
                                  <div className="space-y-1.5">
                                    {m.reading && m.pitchAccent ? (
                                      <PitchAccentChart
                                        reading={m.reading}
                                        pitchAccent={m.pitchAccent}
                                        compact
                                      />
                                    ) : m.reading ? (
                                      <div lang="ja" className="font-ja text-sm font-medium text-[var(--ja-accent)]">
                                        {m.reading}
                                      </div>
                                    ) : null}
                                    <div className="flex flex-wrap gap-1.5 text-[11px]">
                                      {res.pos && res.pos.length > 0 ? (
                                        res.pos.map((tag, pi) => (
                                          <span
                                            key={`${tag.coarse}-${tag.detail ?? ''}-${pi}`}
                                            className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[var(--text-secondary)]"
                                          >
                                            {formatPosTagLabel(tag)}
                                          </span>
                                        ))
                                      ) : m.pos ? (
                                        <span className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[var(--text-secondary)]">
                                          {m.pos}
                                        </span>
                                      ) : null}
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

                              {res.lang === 'en' && (() => {
                                const m = res.meta as EnMeta;
                                return (
                                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                    {res.pos?.map((tag, pi) => (
                                      <span
                                        key={`${tag.coarse}-${tag.detail ?? ''}-${pi}`}
                                        className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[var(--text-secondary)]"
                                      >
                                        {formatPosTagLabel(tag)}
                                      </span>
                                    ))}
                                    {m.register && m.register !== 'neutral' && (
                                      <span className="rounded-md border border-[var(--en-border)] bg-[var(--en-soft)] px-2 py-0.5 font-medium text-[var(--en-accent)]">
                                        {EN_REGISTER_LABELS[m.register]}
                                      </span>
                                    )}
                                    {m.collocations.slice(0, 4).map((col) => (
                                      <button
                                        key={col}
                                        type="button"
                                        onClick={() =>
                                          speakText(col, 'en', settings.speechRate, {
                                            onError: (msg) => onNotify(msg, 'warning'),
                                          })
                                        }
                                        lang="en"
                                        className="font-en rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-0.5 text-[var(--text-secondary)] active:scale-95"
                                      >
                                        {col}
                                      </button>
                                    ))}
                                  </div>
                                );
                              })()}

                              {res.lang === 'ko' && (() => {
                                const m = res.meta as KoMeta;
                                return (
                                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                    {m.actualPronunciation && (
                                      <span
                                        lang="ko"
                                        className="font-ko rounded-md border border-[var(--ko-border)] bg-[var(--ko-soft)] px-2 py-0.5 font-semibold text-[var(--ko-accent)]"
                                      >
                                        实读 {m.actualPronunciation}
                                      </span>
                                    )}
                                    {m.hanja && (
                                      <span className="font-hanja rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-0.5 font-semibold text-[var(--text-primary)]">
                                        漢字 {m.hanja}
                                      </span>
                                    )}
                                    {res.pos && res.pos.length > 0 ? (
                                      res.pos.map((tag, pi) => (
                                        <span
                                          key={`${tag.coarse}-${tag.detail ?? ''}-${pi}`}
                                          className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                                        >
                                          {formatPosTagLabel(tag)}
                                        </span>
                                      ))
                                    ) : m.pos ? (
                                      <span className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                                        {m.pos}
                                      </span>
                                    ) : null}
                                  </div>
                                );
                              })()}
                            </div>

                            {/* Real human audio with Web Speech fallback */}
                            <button
                              type="button"
                              onClick={() => handlePlayAudio(res)}
                              aria-label="播放词典发音"
                              style={
                                playingId === res.id
                                  ? {
                                      color: rc.accentVar,
                                      borderColor: rc.borderVar,
                                      backgroundColor: rc.softVar,
                                    }
                                  : undefined
                              }
                              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition active:scale-95 hover:text-[var(--text-primary)]"
                            >
                              <Volume2
                                className={`h-4 w-4 ${playingId === res.id ? 'animate-pulse' : ''}`}
                              />
                            </button>
                          </div>

                          {/* Primary Meaning */}
                          <div className="mt-3 space-y-1.5 rounded-xl bg-[var(--bg-base)]/80 px-3 py-2.5">
                            <p className="font-zh text-[15px] font-semibold leading-snug text-[var(--text-primary)]">
                              {res.meaning || res.secondaryMeanings?.[0] || '（点击编辑补充释义）'}
                            </p>
                            {res.secondaryMeanings && res.secondaryMeanings.length > 0 && (
                              <ul className="space-y-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                                {res.secondaryMeanings
                                  .filter((s) => s !== res.meaning)
                                  .slice(0, 3)
                                  .map((sec, idx) => (
                                    <li key={idx} className="truncate sm:whitespace-normal">
                                      · {sec}
                                    </li>
                                  ))}
                              </ul>
                            )}
                            {res.lang === 'en' && (res.meta as EnMeta).nuance && (
                              <p className="font-zh pt-1 text-[11px] text-[var(--text-muted)]">
                                {(res.meta as EnMeta).nuance}
                              </p>
                            )}
                          </div>

                          {/* Dictionary Example Chips (tap to copy into context input) */}
                          {res.examples.length > 0 && (
                            <div className="mt-2.5 space-y-1">
                              {res.examples.slice(0, 2).map((ex, i) => (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() =>
                                    setCardContextMap((prev) => ({
                                      ...prev,
                                      [res.id]: ex.sentence,
                                    }))
                                  }
                                  className="block w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/50 px-2.5 py-2 text-left transition hover:border-[var(--border-strong)]"
                                >
                                  <p
                                    lang={rc.htmlLang}
                                    className={`${rc.fontClass} text-xs leading-relaxed text-[var(--text-primary)]`}
                                  >
                                    {ex.sentence}
                                  </p>
                                  {ex.translation && (
                                    <p className="font-zh mt-0.5 text-[11px] text-[var(--text-muted)]">
                                      {ex.translation}
                                    </p>
                                  )}
                                </button>
                              ))}
                            </div>
                          )}

                          {/* Optional Quick Context Input + One-Tap Save Buttons */}
                          <div className="mt-3 space-y-2 border-t border-[var(--border-subtle)] pt-3">
                            <input
                              type="text"
                              lang={rc.htmlLang}
                              value={ctxVal}
                              onChange={(e) =>
                                setCardContextMap((prev) => ({
                                  ...prev,
                                  [res.id]: e.target.value,
                                }))
                              }
                              placeholder="可选：顺手贴一句原句（留空自动带入词典例句）"
                              className={`${rc.fontClass} w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none`}
                            />

                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                              <span className="text-[10px] text-[var(--text-muted)]">
                                来源：{res.sources.join(' · ')}
                              </span>

                              {savedAs ? (
                                <span className="inline-flex h-9 self-end items-center gap-1 whitespace-nowrap rounded-xl border border-emerald-500/35 bg-emerald-500/12 px-3 text-xs font-semibold text-emerald-400">
                                  <Check className="h-3.5 w-3.5" />
                                  已{savedAs === 'inbox' ? '收入收件箱' : '加入复习库'}
                                </span>
                              ) : (
                                <div className="flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleEditResultBeforeSave(res)}
                                    title="编辑详情后保存"
                                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] active:scale-95"
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleQuickSaveResult(res, 'inbox')}
                                    className="inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 text-xs font-semibold text-[var(--text-primary)] active:scale-95"
                                  >
                                    <Inbox className="h-3.5 w-3.5" />
                                    收入收件箱
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleQuickSaveResult(res, 'active')}
                                    style={{ backgroundColor: rc.accentVar }}
                                    className="inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl px-3 text-xs font-semibold text-white shadow-xs active:scale-95"
                                  >
                                    <Layers className="h-3.5 w-3.5" />
                                    直接复习
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  !isQuerying && (
                    <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 text-center">
                      <p className="font-zh text-sm font-medium text-[var(--text-primary)]">
                        {currentLookupError
                          ? '在线词典接口暂时超时或不可用'
                          : `常规词典未直接命中「${trimmedQuery}」`}
                      </p>
                      <p className="font-zh text-xs text-[var(--text-secondary)]">
                        {isReverseZh
                          ? `中文口语或整句可以一键点「AI 地道译词」，直接获取最自然的${cfg.zhName}表达并辨析语感。`
                          : '如果是整句、剧集台词或生僻短语，可以一键「拆解整句」挑出核心表达，或用「AI 深度解析」。'}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        {isReverseZh ? (
                          <button
                            type="button"
                            onClick={handleAiZhTranslate}
                            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-violet-400/55 bg-violet-500/20 px-3.5 text-xs font-semibold text-violet-200 active:scale-95"
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                            AI 地道译为{cfg.zhName}
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={handleSentenceBreakdown}
                              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-violet-400/55 bg-violet-500/20 px-3.5 text-xs font-semibold text-violet-200 active:scale-95"
                            >
                              <Scissors className="h-3.5 w-3.5" />
                              AI 拆解句中生词
                            </button>
                            <button
                              type="button"
                              onClick={handleAiDeepLookup}
                              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-violet-400/40 bg-violet-500/12 px-3 text-xs font-semibold text-violet-300 active:scale-95"
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                              单条深度解析
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            onManualCapture(
                              isReverseZh
                                ? {
                                    lang,
                                    meaning: trimmedQuery,
                                    status: settings.defaultCaptureStatus,
                                  }
                                : {
                                    lang,
                                    term: trimmedQuery,
                                    status: settings.defaultCaptureStatus,
                                  },
                            )
                          }
                          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 text-xs font-semibold text-[var(--text-primary)] active:scale-95"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          手动录入
                        </button>
                      </div>
                    </div>
                  )
                )}

                {/* External Fallback Dictionary Links */}
                {externalLinks.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-3.5 py-2.5 text-xs">
                    <span className="text-[var(--text-muted)]">超纲词外链兜底</span>
                    <div className="flex flex-wrap items-center gap-2">
                      {externalLinks.map((lnk) => (
                        <a
                          key={lnk.label}
                          href={lnk.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:underline"
                        >
                          {lnk.label}
                          <ExternalLink className="h-3 w-3 opacity-70" />
                        </a>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
