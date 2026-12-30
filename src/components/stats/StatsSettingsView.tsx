import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Moon,
  RefreshCw,
  Share,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  clearAllVocabData,
  exportBackupPayload,
  importBackupPayload,
  resetDemoData,
} from '../../db/database';
import { isCardDue } from '../../services/fsrsService';
import type { ApiTokenRecord, CreatedApiToken } from '../../services/museApi';
import { getVoiceDiagnostics, speakText, type VoiceDiagnostic } from '../../services/ttsService';
import type { AppSettings, Lang, ReviewLogEntry, VocabItem } from '../../types/vocab';
import { getLocalDayKey, LANG_CONFIG, LANG_ORDER } from '../../utils/langUtils';
import { LangBadge } from '../shared/LangBadge';
import { CloudSyncCard, type CloudSyncState } from './CloudSyncCard';

interface StatsSettingsViewProps {
  allItems: VocabItem[];
  excerptsCount?: number;
  reviewLogs: ReviewLogEntry[];
  nowTick: number;
  settings: AppSettings;
  cloud: CloudSyncState;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onCloudSignIn: (email: string, password: string) => Promise<void>;
  onCloudSignUp: (email: string, password: string) => Promise<{ needsEmailConfirm: boolean }>;
  onCloudSignOut: () => Promise<void>;
  onCloudSyncNow: () => Promise<boolean>;
  onListApiTokens: () => Promise<ApiTokenRecord[]>;
  onCreateApiToken: (label: string) => Promise<CreatedApiToken>;
  onRevokeApiToken: (tokenId: string) => Promise<boolean>;
  onNotify: (text: string, tone?: 'info' | 'success' | 'warning') => void;
}

const SPEECH_RATES = [0.7, 0.85, 0.95, 1.0, 1.15] as const;
const RETENTION_OPTIONS = [
  { value: 0.85, label: '85% 轻松' },
  { value: 0.9, label: '90% 均衡' },
  { value: 0.93, label: '93% 高强' },
] as const;

const VOICE_SAMPLES: Record<Lang, string> = {
  ja: 'この店の雰囲気が好きです',
  en: 'Subtle nuance matters in context',
  ko: '이 카페는 분위기가 정말 좋아요',
};

export function StatsSettingsView({
  allItems,
  excerptsCount = 0,
  reviewLogs,
  nowTick,
  settings,
  cloud,
  onUpdateSettings,
  onCloudSignIn,
  onCloudSignUp,
  onCloudSignOut,
  onCloudSyncNow,
  onListApiTokens,
  onCreateApiToken,
  onRevokeApiToken,
  onNotify,
}: StatsSettingsViewProps) {
  const [voices, setVoices] = useState<VoiceDiagnostic[]>(() => getVoiceDiagnostics());
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [confirmAction, setConfirmAction] = useState<'reset' | 'clear' | null>(null);
  const [storagePersisted, setStoragePersisted] = useState<boolean | null>(null);
  const [showKeys, setShowKeys] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setVoices(getVoiceDiagnostics()), 600);
    if (navigator.storage?.persisted) {
      navigator.storage
        .persisted()
        .then((p) => setStoragePersisted(p))
        .catch(() => {});
    }
    return () => window.clearTimeout(timer);
  }, []);

  const now = nowTick;

  const perLangStats = useMemo(() => {
    return LANG_ORDER.map((lang) => {
      const items = allItems.filter((i) => i.lang === lang);
      const active = items.filter((i) => i.status === 'active');
      const due = active.filter((i) => isCardDue(i, now));
      const inbox = items.filter((i) => i.status === 'inbox');
      const archived = items.filter((i) => i.status === 'archived');
      const mastered = active.filter((i) => i.fsrs.stability >= 14);
      const linked = items.filter((i) => i.linkedIds.length > 0);
      return {
        lang,
        total: items.length,
        active: active.length,
        due: due.length,
        inbox: inbox.length,
        archived: archived.length,
        mastered: mastered.length,
        linked: linked.length,
      };
    });
  }, [allItems, now]);

  // 14-day review activity heat strip
  const heatmapDays = useMemo(() => {
    const counts = new Map<string, number>();
    for (const log of reviewLogs) {
      counts.set(log.dayKey, (counts.get(log.dayKey) ?? 0) + 1);
    }
    const result: { dayKey: string; label: string; count: number }[] = [];
    for (let i = 13; i >= 0; i--) {
      const ts = now - i * 86_400_000;
      const key = getLocalDayKey(ts);
      const d = new Date(ts);
      result.push({
        dayKey: key,
        label: `${d.getMonth() + 1}/${d.getDate()}`,
        count: counts.get(key) ?? 0,
      });
    }
    return result;
  }, [reviewLogs, now]);

  const todayCount = heatmapDays[heatmapDays.length - 1]?.count ?? 0;

  // Periodic visual backup reminder (non-blocking: only tints the Export Backup button)
  const MS_PER_DAY = 86_400_000;
  const hasEverBackedUp = typeof settings.lastBackupAt === 'number' && settings.lastBackupAt > 0;
  const daysSinceBackup = hasEverBackedUp
    ? Math.max(0, Math.floor((now - settings.lastBackupAt!) / MS_PER_DAY))
    : null;
  const newWordsSinceBackup = hasEverBackedUp
    ? Math.max(0, allItems.length - (settings.lastBackupVocabCount ?? 0))
    : allItems.length;
  const overdueByDays = hasEverBackedUp && now - settings.lastBackupAt! > 30 * MS_PER_DAY;
  const overdueByNewWords = hasEverBackedUp && newWordsSinceBackup > 20;
  const neverBackedUpTrigger = !hasEverBackedUp && allItems.length >= 10;
  const needsBackupReminder = overdueByDays || overdueByNewWords || neverBackedUpTrigger;

  const backupButtonLabel = !needsBackupReminder
    ? '导出 JSON 备份'
    : overdueByDays
      ? `立即备份（已 ${daysSinceBackup} 天未备份）`
      : neverBackedUpTrigger
        ? `立即备份（尚未备份 · ${allItems.length} 词）`
        : daysSinceBackup && daysSinceBackup > 0
          ? `立即备份（已 ${daysSinceBackup} 天 · 新增 ${newWordsSinceBackup} 词）`
          : `立即备份（新增 ${newWordsSinceBackup} 词）`;

  const recordBackupSuccess = (vocabCount: number) => {
    onUpdateSettings({
      lastBackupAt: Date.now(),
      lastBackupVocabCount: vocabCount,
    });
  };

  const handleExportJson = async () => {
    try {
      // In cloud mode, pull latest cloud rows first so the exported backup always reflects cloud truth
      let exportedFromCloud = false;
      if (cloud.user) {
        exportedFromCloud = await onCloudSyncNow();
      }

      const payload = await exportBackupPayload();
      const json = JSON.stringify(payload, null, 2);
      const filename = `trilex-backup-${getLocalDayKey()}.json`;
      const blob = new Blob([json], { type: 'application/json' });
      const file = new File([blob], filename, { type: 'application/json' });

      // Prefer iOS native Share Sheet (save straight to iCloud Drive / Files / AirDrop)
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: 'TriLex 三语生词本备份',
        });
        recordBackupSuccess(payload.vocab.length);
        onNotify(
          exportedFromCloud ? '已同步云端并唤起系统分享保存备份' : '已唤起系统分享保存备份文件',
          'success',
        );
        return;
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      recordBackupSuccess(payload.vocab.length);
      const exportedExCount = payload.excerpts?.length ?? 0;
      const summaryLabel =
        exportedExCount > 0
          ? `${payload.vocab.length} 个词条、${exportedExCount} 条摘录`
          : `${payload.vocab.length} 个词条`;
      onNotify(
        exportedFromCloud ? `已导出云端最新 ${summaryLabel}备份` : `已导出 ${summaryLabel}备份`,
        'success',
      );
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      onNotify('导出失败，请重试', 'warning');
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await importBackupPayload(parsed, importMode);
      const countText =
        res.excerptCount > 0
          ? `${res.vocabCount} 个词条与 ${res.excerptCount} 条摘录`
          : `${res.vocabCount} 个词条`;
      onNotify(
        `成功${importMode === 'merge' ? '合并' : '覆盖'}导入 ${countText}`,
        'success',
      );
    } catch (err) {
      onNotify(`导入失败：${(err as Error).message}`, 'warning');
    } finally {
      e.target.value = '';
    }
  };

  const handleConfirmDanger = async () => {
    if (confirmAction === 'reset') {
      await resetDemoData();
      onNotify('已重置为三语精选示例词库', 'success');
    } else if (confirmAction === 'clear') {
      await clearAllVocabData();
      onNotify('已清空所有本地词库数据', 'info');
    }
    setConfirmAction(null);
  };

  return (
    <div className="space-y-4">
      {/* Summary Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-zh text-lg font-bold text-[var(--text-primary)]">统计与设置</h1>
          <p className="font-zh text-xs text-[var(--text-secondary)]">
            {cloud.user
              ? 'Supabase 云同步 + 本地离线缓存 · FSRS-6 驱动'
              : '本地 IndexedDB 离线存储 · FSRS-6 驱动'}
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            onUpdateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
          }
          className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 text-xs font-semibold text-[var(--text-primary)] active:scale-95"
        >
          {settings.theme === 'dark' ? (
            <>
              <Sun className="h-4 w-4 text-amber-400" />
              浅色
            </>
          ) : (
            <>
              <Moon className="h-4 w-4 text-indigo-500" />
              深色
            </>
          )}
        </button>
      </div>

      {/* Supabase Cloud Sync & Account Card */}
      <CloudSyncCard
        cloud={cloud}
        settings={settings}
        onUpdateSettings={onUpdateSettings}
        onSignIn={onCloudSignIn}
        onSignUp={onCloudSignUp}
        onSignOut={onCloudSignOut}
        onSyncNow={onCloudSyncNow}
        onListApiTokens={onListApiTokens}
        onCreateApiToken={onCreateApiToken}
        onRevokeApiToken={onRevokeApiToken}
        onNotify={onNotify}
      />

      {/* 14-Day Activity Card */}
      <div className="rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="mb-3 flex items-baseline justify-between">
          <div>
            <span className="text-xs font-medium text-[var(--text-secondary)]">近 14 日复习节律</span>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span
                data-testid="stats-today-count"
                className="font-mono-tech text-2xl font-bold text-[var(--text-primary)]"
              >
                {todayCount}
              </span>
              <span className="text-xs text-[var(--text-muted)]">
                今日复习（次·全语种）· 累计 {reviewLogs.length} 次
              </span>
            </div>
          </div>
          <span className="font-mono-tech text-xs text-[var(--text-muted)]">
            词库 {allItems.length} · 摘录 {excerptsCount}
          </span>
        </div>

        <div className="grid grid-cols-14 gap-1.5">
          {heatmapDays.map((d) => {
            const level =
              d.count === 0 ? 0 : d.count < 5 ? 1 : d.count < 15 ? 2 : 3;
            const bg =
              level === 0
                ? 'bg-[var(--bg-elevated)]'
                : level === 1
                  ? 'bg-emerald-500/30'
                  : level === 2
                    ? 'bg-emerald-500/60'
                    : 'bg-emerald-400';
            return (
              <div key={d.dayKey} className="flex flex-col items-center gap-1">
                <div
                  title={`${d.label}: ${d.count} 次`}
                  className={`h-7 w-full rounded-md transition ${bg}`}
                />
              </div>
            );
          })}
        </div>
        <div className="mt-1.5 flex justify-between text-[10px] text-[var(--text-muted)]">
          <span>{heatmapDays[0]?.label}</span>
          <span>今天</span>
        </div>
      </div>

      {/* Per-Language Breakdown */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        {perLangStats.map((st) => {
          const cfg = LANG_CONFIG[st.lang];
          return (
            <div
              key={st.lang}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5"
            >
              <div className="flex items-center justify-between">
                <LangBadge lang={st.lang} variant="native" size="sm" />
                <span className="font-mono-tech text-xs font-semibold text-[var(--text-secondary)]">
                  共 {st.total} 词
                </span>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-1.5 text-center">
                <div className="rounded-xl bg-[var(--bg-base)] py-2">
                  <div
                    style={{ color: st.due > 0 ? cfg.accentVar : 'var(--text-muted)' }}
                    className="font-mono-tech text-base font-bold"
                  >
                    {st.due}
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)]">待复习</div>
                </div>
                <div className="rounded-xl bg-[var(--bg-base)] py-2">
                  <div className="font-mono-tech text-base font-bold text-[var(--text-primary)]">
                    {st.active}
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)]">正式库</div>
                </div>
                <div className="rounded-xl bg-[var(--bg-base)] py-2">
                  <div className="font-mono-tech text-base font-bold text-[var(--text-secondary)]">
                    {st.linked}
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)]">已关联</div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Speech / TTS Settings & iOS Voice Diagnostics */}
      <div className="space-y-3.5 rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <Volume2 className="h-4 w-4 text-[var(--en-accent)]" />
            语音朗读与三语语音包检测
          </div>
          <button
            type="button"
            onClick={() => {
              setVoices(getVoiceDiagnostics());
              onNotify('已刷新系统语音包状态', 'info');
            }}
            className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </button>
        </div>

        {/* Speed Selector */}
        <div className="space-y-1.5">
          <span className="text-xs text-[var(--text-secondary)]">默认朗读语速</span>
          <div className="grid grid-cols-5 gap-1.5">
            {SPEECH_RATES.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => onUpdateSettings({ speechRate: r })}
                className={`font-mono-tech h-9 rounded-xl border text-xs font-semibold transition ${
                  Math.abs(settings.speechRate - r) < 0.02
                    ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-muted)]'
                }`}
              >
                {r}x
              </button>
            ))}
          </div>
        </div>

        {/* Auto-speak on Reveal Toggle */}
        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 py-2.5">
          <div>
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              显示答案时自动朗读
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              点按「显示答案」瞬间触发朗读，完整兼容 iOS Safari 音频策略
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.autoSpeakOnReveal}
            onChange={(e) => onUpdateSettings({ autoSpeakOnReveal: e.target.checked })}
            className="h-5 w-5 accent-emerald-500"
          />
        </label>

        {/* Per-Language Voice Diagnostics */}
        <div className="space-y-1.5">
          {voices.map((v) => (
            <div
              key={v.lang}
              className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <LangBadge lang={v.lang} size="xs" />
                  <span className="font-mono-tech text-xs text-[var(--text-secondary)]">
                    {v.bcp47}
                  </span>
                  {v.available ? (
                    <span className="inline-flex items-center gap-0.5 text-[11px] text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" />
                      可用
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-0.5 text-[11px] text-amber-400">
                      <AlertTriangle className="h-3 w-3" />
                      未检测到
                    </span>
                  )}
                </div>
                <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                  {v.selectedVoiceName ?? '将尝试系统默认语音回退'}
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  speakText(VOICE_SAMPLES[v.lang], v.lang, settings.speechRate, {
                    onError: (m) => onNotify(m, 'warning'),
                  })
                }
                className="h-8 shrink-0 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 text-xs font-medium text-[var(--text-primary)] active:scale-95"
              >
                试听
              </button>
            </div>
          ))}
          <p className="px-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
            iOS 提示：如某语种声音生硬或无声，请前往 iPhone「设置 → 辅助功能 → 朗读内容 → 声音」下载日语 (Kyoko/O-ren)、英语 (Samantha) 与韩语 (Yuna) 增强版语音包。
          </p>
        </div>
      </div>

      {/* FSRS & Capture Preferences */}
      <div className="space-y-3 rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <span className="text-sm font-semibold text-[var(--text-primary)]">复习算法与录入偏好</span>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--text-secondary)]">FSRS 目标记忆留存率</span>
            <span className="font-mono-tech text-[var(--text-muted)]">
              {Math.round(settings.desiredRetention * 100)}%
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {RETENTION_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => onUpdateSettings({ desiredRetention: opt.value })}
                className={`h-9 rounded-xl border text-xs font-medium transition ${
                  Math.abs(settings.desiredRetention - opt.value) < 0.01
                    ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-muted)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 py-2.5">
          <span className="text-xs font-medium text-[var(--text-primary)]">快速录入默认去向</span>
          <div className="flex gap-1">
            {(
              [
                { id: 'inbox', label: '收件箱' },
                { id: 'active', label: '正式库' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onUpdateSettings({ defaultCaptureStatus: opt.id })}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                  settings.defaultCaptureStatus === opt.id
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Online Dictionary & BYOK AI Settings */}
      <div
        id="dict-ai-settings"
        className="space-y-3.5 rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <Sparkles className="h-4 w-4 text-violet-400" />
            在线查词与 AI 深度解析（可选 BYOK）
          </div>
          <button
            type="button"
            onClick={() => setShowKeys((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
          >
            {showKeys ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
            {showKeys ? '隐藏密钥' : '显示密钥'}
          </button>
        </div>

        {/* KrDict Korean API Key */}
        <div className="space-y-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <label className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <KeyRound className="h-3.5 w-3.5 text-[var(--ko-accent)]" />
              韩语·国立国语院 API Key（可选）
            </label>
            <a
              href="https://krdict.korean.go.kr/chn/openApi/openApiInfo"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] text-[var(--ko-accent)] hover:underline"
            >
              免费申请指南
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <input
            type={showKeys ? 'text' : 'password'}
            value={settings.krdictApiKey ?? ''}
            onChange={(e) => onUpdateSettings({ krdictApiKey: e.target.value })}
            placeholder="留空时自动降级为 有道韩汉 + Wiktionary"
            autoComplete="off"
            className="font-mono-tech w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--ko-border)] focus:outline-none"
          />
          <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
            填写后查韩语优先拉取韩国国立国语院官方中韩辞典（含标准发音、汉字词与原形）；仅保存在本机 IndexedDB。
          </p>
        </div>

        {/* OpenAI Compatible BYOK Settings */}
        <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
          <div className="text-xs font-semibold text-[var(--text-primary)]">
            AI 深度查词接口（OpenAI 兼容格式）
          </div>

          <div className="space-y-1">
            <label className="text-[11px] text-[var(--text-secondary)]">API Base URL</label>
            <input
              type="url"
              value={settings.aiBaseUrl ?? 'https://api.openai.com/v1'}
              onChange={(e) => onUpdateSettings({ aiBaseUrl: e.target.value })}
              placeholder="https://api.openai.com/v1"
              className="font-mono-tech w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[11px] text-[var(--text-secondary)]">API Key</label>
            <input
              type={showKeys ? 'text' : 'password'}
              value={settings.aiApiKey ?? ''}
              onChange={(e) => onUpdateSettings({ aiApiKey: e.target.value })}
              placeholder="sk-...（支持 OpenAI / DeepSeek / OpenRouter 等）"
              autoComplete="off"
              className="font-mono-tech w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] text-[var(--text-secondary)]">模型名称 (Model)</label>
            <input
              type="text"
              value={settings.aiModel ?? 'gpt-4o-mini'}
              onChange={(e) => onUpdateSettings({ aiModel: e.target.value })}
              placeholder="gpt-4o-mini"
              className="font-mono-tech w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none"
            />
            <div className="flex flex-wrap gap-1.5">
              {['gpt-4o-mini', 'deepseek-chat', 'gemini-2.5-flash'].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => onUpdateSettings({ aiModel: m })}
                  className={`font-mono-tech rounded-lg border px-2 py-0.5 text-[11px] ${
                    settings.aiModel === m
                      ? 'border-violet-400/50 bg-violet-500/15 text-violet-300'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
          <p className="text-[11px] text-[var(--text-muted)]">
            密钥仅保存在本设备浏览器本地存储中，用于解析整句、动词活用变形、日语声调与语感辨析。
          </p>
        </div>

        {/* Optional Custom Dictionary Proxy Override */}
        <div className="space-y-1">
          <label className="text-[11px] text-[var(--text-secondary)]">
            自定义词典代理地址（可选，留空自动适配本地 Vite 代理 / 云端边缘代理）
          </label>
          <input
            type="url"
            value={settings.dictProxyBaseUrl ?? ''}
            onChange={(e) => onUpdateSettings({ dictProxyBaseUrl: e.target.value })}
            placeholder="留空使用默认代理"
            className="font-mono-tech w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none"
          />
        </div>
      </div>

      {/* iOS Home Screen PWA Guide */}
      <div className="space-y-2 rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          <Smartphone className="h-4 w-4 text-[var(--ko-accent)]" />
          iPhone 最佳体验：添加到主屏幕
        </div>
        <p className="font-zh text-xs leading-relaxed text-[var(--text-secondary)]">
          在 iOS Safari 中点击底部 <Share className="mx-0.5 inline h-3.5 w-3.5 align-text-bottom" />
          <strong>分享</strong> 按钮，选择「<strong>添加到主屏幕</strong>」即可获得全屏离线体验；建议配合下方功能定期导出备份，防止浏览器清理缓存导致数据丢失。
        </p>
      </div>

      {/* Local-First Data Backup & Restore */}
      <div
        id="backup-settings"
        className="space-y-3 rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <Database className="h-4 w-4 text-[var(--ja-accent)]" />
            本地数据与离线备份
          </div>
          <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">
            {storagePersisted === true ? '持久化已保护' : 'IndexedDB 本地存储'}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleExportJson}
            data-backup-alert={needsBackupReminder ? 'true' : 'false'}
            className={`relative flex h-11 items-center justify-center gap-1.5 rounded-2xl border px-3 text-xs font-semibold transition active:scale-95 ${
              needsBackupReminder
                ? 'col-span-2 animate-backup-breathe border-rose-500/70 bg-rose-500/15 text-rose-500 dark:text-rose-300'
                : 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
            }`}
          >
            {needsBackupReminder && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -top-1 -right-1 flex h-3 w-3"
              >
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-75" />
                <span className="relative inline-flex h-3 w-3 rounded-full bg-rose-500 ring-2 ring-[var(--bg-surface)]" />
              </span>
            )}
            <Download className="h-4 w-4 shrink-0" />
            <span className="truncate">{backupButtonLabel}</span>
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className={`flex h-11 items-center justify-center gap-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] text-xs font-semibold text-[var(--text-primary)] active:scale-95 ${
              needsBackupReminder ? 'col-span-2' : ''
            }`}
          >
            <Upload className="h-4 w-4" />
            导入恢复
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={handleImportFile}
            className="hidden"
          />
        </div>

        <p className="font-zh text-[11px] leading-relaxed text-[var(--text-muted)]">
          {hasEverBackedUp
            ? `上次导出备份：${getLocalDayKey(settings.lastBackupAt!)}${
                newWordsSinceBackup > 0 ? `（之后新增 ${newWordsSinceBackup} 词）` : '（已是最新）'
              }`
            : '尚未导出过备份；建议定期保存一份 JSON 到手机「文件」或 iCloud 以防数据丢失。'}
        </p>

        <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
          <span>导入模式：</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setImportMode('merge')}
              className={importMode === 'merge' ? 'font-semibold text-[var(--text-primary)]' : ''}
            >
              合并（保留现有）
            </button>
            <span>·</span>
            <button
              type="button"
              onClick={() => setImportMode('replace')}
              className={importMode === 'replace' ? 'font-semibold text-rose-400' : ''}
            >
              覆盖全部
            </button>
          </div>
        </div>

        {/* Reset / Clear Actions */}
        <div className="border-t border-[var(--border-subtle)] pt-3">
          {confirmAction ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs">
              <span className="text-rose-300">
                {confirmAction === 'reset'
                  ? '确定恢复为 15 个示例词条？（现有词条将被替换，摘录保留）'
                  : '确定清空所有词条、摘录与复习记录？此操作不可撤回'}
              </span>
              <div className="flex shrink-0 gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="rounded-lg px-2 py-1 text-[var(--text-secondary)]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDanger}
                  className="rounded-lg bg-rose-500 px-2.5 py-1 font-semibold text-white"
                >
                  确认
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between text-xs">
              <button
                type="button"
                onClick={() => setConfirmAction('reset')}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                恢复示例词库
              </button>
              <button
                type="button"
                onClick={() => setConfirmAction('clear')}
                className="inline-flex items-center gap-1 text-[var(--text-muted)] hover:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
                清空全部数据
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
