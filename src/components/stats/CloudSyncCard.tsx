import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Cloud,
  CloudOff,
  Loader2,
  LogIn,
  LogOut,
  Mail,
  RefreshCw,
  Settings2,
  ShieldAlert,
  UserPlus,
} from 'lucide-react';
import { useState } from 'react';
import { isForbiddenServiceKey } from '../../config/supabaseConfig';
import type { AppSettings } from '../../types/vocab';

export interface CloudSyncState {
  configured: boolean;
  configSource: 'page-constant' | 'settings' | 'none';
  keyRejected: boolean;
  user: { id: string; email: string } | null;
  status: 'local' | 'syncing' | 'synced' | 'offline' | 'error';
  pendingCount: number;
  lastSyncAt: number | null;
  errorMessage: string | null;
}

interface CloudSyncCardProps {
  cloud: CloudSyncState;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onSignIn: (email: string, password: string) => Promise<void>;
  onSignUp: (email: string, password: string) => Promise<{ needsEmailConfirm: boolean }>;
  onSignOut: () => Promise<void>;
  onSyncNow: () => Promise<boolean>;
}

function formatSyncTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function CloudSyncCard({
  cloud,
  settings,
  onUpdateSettings,
  onSignIn,
  onSignUp,
  onSignOut,
  onSyncNow,
}: CloudSyncCardProps) {
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authInfo, setAuthInfo] = useState<string | null>(null);
  const [showConfig, setShowConfig] = useState(!cloud.configured);

  const [urlDraft, setUrlDraft] = useState(settings.supabaseUrl ?? '');
  const [keyDraft, setKeyDraft] = useState(settings.supabaseAnonKey ?? '');
  const [configError, setConfigError] = useState<string | null>(null);

  const handleSaveConfig = () => {
    const u = urlDraft.trim();
    const k = keyDraft.trim();
    if (k && isForbiddenServiceKey(k)) {
      setConfigError('检测到 service_role / secret 密钥！前端仅允许填写 anon / publishable key。');
      return;
    }
    if (u && !/^https?:\/\/.+/.test(u)) {
      setConfigError('Supabase URL 需以 https://（或本地调试 http://）开头');
      return;
    }
    setConfigError(null);
    onUpdateSettings({ supabaseUrl: u, supabaseAnonKey: k });
    if (u && k) setShowConfig(false);
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setAuthError('请输入邮箱和密码');
      return;
    }
    if (authMode === 'signup' && password.length < 6) {
      setAuthError('密码至少需要 6 位字符');
      return;
    }
    setSubmitting(true);
    setAuthError(null);
    setAuthInfo(null);
    try {
      if (authMode === 'login') {
        await onSignIn(trimmedEmail, password);
        setPassword('');
      } else {
        const res = await onSignUp(trimmedEmail, password);
        setPassword('');
        if (res.needsEmailConfirm) {
          setAuthInfo('注册成功！请前往邮箱点击确认链接后再登录。');
          setAuthMode('login');
        }
      }
    } catch (err) {
      setAuthError((err as Error).message || '操作失败，请检查账号密码或网络');
    } finally {
      setSubmitting(false);
    }
  };

  const statusPill = (() => {
    if (cloud.keyRejected) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-400">
          <ShieldAlert className="h-3 w-3" />
          密钥不安全
        </span>
      );
    }
    if (!cloud.configured) {
      return (
        <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">
          本地模式（未配置）
        </span>
      );
    }
    if (!cloud.user) {
      return (
        <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">
          本地模式
        </span>
      );
    }
    if (cloud.status === 'syncing') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--en-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--en-accent)]">
          <Loader2 className="h-3 w-3 animate-spin" />
          同步中
        </span>
      );
    }
    if (cloud.status === 'offline' || cloud.pendingCount > 0) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-400">
          <CloudOff className="h-3 w-3" />
          待补同步 {cloud.pendingCount > 0 ? `(${cloud.pendingCount})` : ''}
        </span>
      );
    }
    if (cloud.status === 'error') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-400">
          <AlertTriangle className="h-3 w-3" />
          同步异常
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
        <CheckCircle2 className="h-3 w-3" />
        云端已同步
      </span>
    );
  })();

  return (
    <div
      id="cloud-sync-settings"
      className="space-y-3.5 rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          <Cloud className="h-4 w-4 text-[var(--en-accent)]" />
          Supabase 云同步
        </div>
        {statusPill}
      </div>

      {cloud.keyRejected && (
        <div className="flex items-start gap-2 rounded-2xl border border-rose-500/35 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-300">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            检测到 <code className="font-mono-tech">service_role</code> 密钥！出于安全限制已阻止连接，请改填项目设置中的{' '}
            <strong>anon / publishable key</strong>（配合 RLS 使用）。
          </span>
        </div>
      )}

      {/* Logged-In Account Panel */}
      {cloud.user ? (
        <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <Mail className="h-3.5 w-3.5 shrink-0 text-[var(--en-accent)]" />
                <span className="truncate" data-testid="cloud-user-email">
                  {cloud.user.email}
                </span>
              </div>
              <p className="font-zh mt-0.5 text-[11px] text-[var(--text-muted)]">
                {cloud.lastSyncAt
                  ? `最近同步：${formatSyncTime(cloud.lastSyncAt)}`
                  : '已接入云端词库（支持离线复习与外部 AI 写入）'}
                {cloud.pendingCount > 0 ? ` · 离线队列 ${cloud.pendingCount} 条` : ''}
              </p>
            </div>
          </div>

          {cloud.errorMessage && (
            <p className="font-zh rounded-xl bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
              {cloud.errorMessage}
            </p>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={cloud.status === 'syncing'}
              onClick={() => void onSyncNow()}
              className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs font-semibold text-[var(--text-primary)] transition active:scale-95 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${cloud.status === 'syncing' ? 'animate-spin' : ''}`} />
              立即同步
            </button>
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-secondary)] transition active:scale-95 hover:text-rose-400"
            >
              <LogOut className="h-3.5 w-3.5" />
              退出登录
            </button>
          </div>
        </div>
      ) : cloud.configured && !cloud.keyRejected ? (
        /* Login / Sign Up Form */
        <form
          onSubmit={handleAuthSubmit}
          className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3.5"
        >
          <div className="grid grid-cols-2 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
            <button
              type="button"
              onClick={() => {
                setAuthMode('login');
                setAuthError(null);
              }}
              className={`h-8 rounded-lg text-xs font-semibold transition ${
                authMode === 'login'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              邮箱登录
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('signup');
                setAuthError(null);
              }}
              className={`h-8 rounded-lg text-xs font-semibold transition ${
                authMode === 'signup'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              注册账号
            </button>
          </div>

          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="输入邮箱地址"
            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--en-border)] focus:outline-none"
          />
          <input
            type="password"
            required
            autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={authMode === 'login' ? '输入密码' : '设置密码（至少 6 位）'}
            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--en-border)] focus:outline-none"
          />

          {authError && (
            <p className="font-zh text-[11px] text-rose-400">{authError}</p>
          )}
          {authInfo && (
            <p className="font-zh text-[11px] text-emerald-400">{authInfo}</p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--en-accent)] text-xs font-semibold text-white transition active:scale-[0.98] disabled:opacity-60"
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : authMode === 'login' ? (
              <LogIn className="h-3.5 w-3.5" />
            ) : (
              <UserPlus className="h-3.5 w-3.5" />
            )}
            {submitting
              ? authMode === 'login'
                ? '登录并同步词库...'
                : '正在注册...'
              : authMode === 'login'
                ? '登录并同步云端词库'
                : '创建账号并上云'}
          </button>

          <p className="font-zh text-[11px] leading-relaxed text-[var(--text-muted)]">
            未登录时可继续离线本地使用；首次登录将自动把本机词库合并上传至云端，不丢数据。
          </p>
        </form>
      ) : (
        <p className="font-zh text-xs leading-relaxed text-[var(--text-secondary)]">
          尚未配置 Supabase 项目信息。你可以直接在下方填入项目 URL 与 <code className="font-mono-tech">anon key</code>，或在 <code className="font-mono-tech">index.html</code> 顶部常量中配置；未登录时保持本地模式正常可用。
        </p>
      )}

      {/* Collapsible Supabase Project URL / Anon Key Override */}
      <div className="border-t border-[var(--border-subtle)] pt-2.5">
        <button
          type="button"
          onClick={() => {
            setUrlDraft(settings.supabaseUrl ?? '');
            setKeyDraft(settings.supabaseAnonKey ?? '');
            setConfigError(null);
            setShowConfig((v) => !v);
          }}
          className="flex w-full items-center justify-between text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          <span className="inline-flex items-center gap-1.5">
            <Settings2 className="h-3.5 w-3.5" />
            Supabase 连接配置（URL & Anon Key）
          </span>
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showConfig ? 'rotate-180' : ''}`} />
        </button>

        {showConfig && (
          <div className="animate-fade-in mt-2.5 space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
            <div className="space-y-1">
              <label className="text-[11px] text-[var(--text-secondary)]">Supabase Project URL</label>
              <input
                type="url"
                value={urlDraft}
                onChange={(e) => setUrlDraft(e.target.value)}
                placeholder="https://your-project.supabase.co"
                className="font-mono-tech w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] text-[var(--text-secondary)]">
                Anon / Publishable Key（仅公钥，切勿填 service_role）
              </label>
              <input
                type="text"
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                placeholder="eyJhbGciOi... 或 sb_publishable_..."
                autoComplete="off"
                className="font-mono-tech w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
            </div>
            {configError && <p className="font-zh text-[11px] text-rose-400">{configError}</p>}
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[10px] text-[var(--text-muted)]">
                {cloud.configSource === 'page-constant'
                  ? '当前生效：index.html 顶部常量'
                  : cloud.configSource === 'settings'
                    ? '当前生效：本机设置覆盖'
                    : '也可在 index.html 顶部常量配置'}
              </span>
              <button
                type="button"
                onClick={handleSaveConfig}
                className="h-8 shrink-0 rounded-xl bg-[var(--bg-elevated)] px-3 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-strong)] active:scale-95"
              >
                保存配置
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
