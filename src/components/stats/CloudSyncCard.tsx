import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Cloud,
  CloudOff,
  Copy,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  Mail,
  Plus,
  RefreshCw,
  RotateCw,
  Settings2,
  ShieldAlert,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { isForbiddenServiceKey } from '../../config/supabaseConfig';
import {
  isMuseRpcMissingError,
  type ApiTokenRecord,
  type CreatedApiToken,
} from '../../services/museApi';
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
  onListApiTokens: () => Promise<ApiTokenRecord[]>;
  onCreateApiToken: (label: string) => Promise<CreatedApiToken>;
  onRevokeApiToken: (tokenId: string) => Promise<boolean>;
  onNotify: (text: string, tone?: 'info' | 'success' | 'warning') => void;
}

function formatSyncTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatTokenDateTime(iso: string | null): string {
  if (!iso) return '尚未使用';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function CloudSyncCard({
  cloud,
  settings,
  onUpdateSettings,
  onSignIn,
  onSignUp,
  onSignOut,
  onSyncNow,
  onListApiTokens,
  onCreateApiToken,
  onRevokeApiToken,
  onNotify,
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

  // Muse API Token Management (logged-in only; plaintext kept strictly in volatile React memory)
  const [tokens, setTokens] = useState<ApiTokenRecord[]>([]);
  const [tokensLoading, setTokensLoading] = useState(false);
  const [tokensError, setTokensError] = useState<string | null>(null);
  const [tokenLabel, setTokenLabel] = useState('Muse');
  const [tokenBusy, setTokenBusy] = useState<'create' | 'regenerate' | string | null>(null);
  const [revealedToken, setRevealedToken] = useState<CreatedApiToken | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  const loggedInUserId = cloud.user?.id ?? null;

  const refreshTokens = useCallback(async () => {
    if (!loggedInUserId) return;
    setTokensLoading(true);
    setTokensError(null);
    try {
      const list = await onListApiTokens();
      setTokens(list);
    } catch (err) {
      const msg = (err as Error).message || '获取令牌失败';
      setTokensError(
        isMuseRpcMissingError(msg)
          ? '尚未在 Supabase 初始化 Muse API，请先在 SQL Editor 执行 supabase_muse_api.sql 后点击刷新。'
          : msg,
      );
    } finally {
      setTokensLoading(false);
    }
  }, [loggedInUserId, onListApiTokens]);

  useEffect(() => {
    if (!loggedInUserId) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await onListApiTokens();
        if (!cancelled) {
          setTokens(list);
          setTokensError(null);
        }
      } catch (err) {
        if (!cancelled) {
          const msg = (err as Error).message || '获取令牌失败';
          setTokensError(
            isMuseRpcMissingError(msg)
              ? '尚未在 Supabase 初始化 Muse API，请先在 SQL Editor 执行 supabase_muse_api.sql 后点击刷新。'
              : msg,
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loggedInUserId, onListApiTokens]);

  const activeTokens = tokens.filter((t) => !t.is_revoked);

  const handleCreateToken = async () => {
    setTokenBusy('create');
    setTokensError(null);
    setCopiedToken(false);
    try {
      const created = await onCreateApiToken(tokenLabel.trim() || 'Muse');
      setRevealedToken(created);
      await refreshTokens();
      onNotify('已生成 Muse API 令牌，请立即复制保存', 'success');
    } catch (err) {
      const msg = (err as Error).message || '生成令牌失败';
      setTokensError(
        isMuseRpcMissingError(msg)
          ? '尚未在 Supabase 初始化 Muse API，请先执行 supabase_muse_api.sql。'
          : msg,
      );
    } finally {
      setTokenBusy(null);
    }
  };

  const handleRegenerateToken = async () => {
    const label = tokenLabel.trim() || activeTokens[0]?.label || 'Muse';
    const toRevoke = activeTokens.filter((t) => t.label === label);
    const fallbackToRevoke = toRevoke.length > 0 ? toRevoke : activeTokens.slice(0, 1);

    setTokenBusy('regenerate');
    setTokensError(null);
    setCopiedToken(false);
    try {
      // Create new token first so a failure never leaves the user without a working token
      const created = await onCreateApiToken(label);
      for (const old of fallbackToRevoke) {
        try {
          await onRevokeApiToken(old.id);
        } catch {
          // Continue even if an old token was already revoked
        }
      }
      setRevealedToken(created);
      await refreshTokens();
      onNotify('已重新生成令牌并吊销旧令牌，请立即复制保存', 'success');
    } catch (err) {
      const msg = (err as Error).message || '重新生成令牌失败';
      setTokensError(
        isMuseRpcMissingError(msg)
          ? '尚未在 Supabase 初始化 Muse API，请先执行 supabase_muse_api.sql。'
          : msg,
      );
    } finally {
      setTokenBusy(null);
    }
  };

  const handleRevokeToken = async (token: ApiTokenRecord) => {
    setTokenBusy(token.id);
    setTokensError(null);
    try {
      await onRevokeApiToken(token.id);
      if (revealedToken?.id === token.id) {
        setRevealedToken(null);
      }
      await refreshTokens();
      onNotify(`已吊销令牌「${token.label}」`, 'info');
    } catch (err) {
      setTokensError((err as Error).message || '吊销令牌失败');
    } finally {
      setTokenBusy(null);
    }
  };

  const handleCopyRevealedToken = async () => {
    if (!revealedToken) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(revealedToken.token);
      } else {
        const ta = document.createElement('textarea');
        ta.value = revealedToken.token;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setCopiedToken(true);
      onNotify('已复制明文令牌，请妥善保管', 'success');
      window.setTimeout(() => setCopiedToken(false), 2400);
    } catch {
      onNotify('复制失败，请长按手动选择复制', 'warning');
    }
  };

  const handleSignOutClick = async () => {
    setRevealedToken(null);
    setTokens([]);
    setTokensError(null);
    await onSignOut();
  };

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

      {/* Logged-In Account Panel + Muse API Token Section */}
      {cloud.user ? (
        <div className="space-y-3">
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
                onClick={() => void handleSignOutClick()}
                className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-secondary)] transition active:scale-95 hover:text-rose-400"
              >
                <LogOut className="h-3.5 w-3.5" />
                退出登录
              </button>
            </div>
          </div>

          {/* Muse API Direct Ingestion Section (ONLY rendered while logged in) */}
          <div
            data-testid="muse-api-section"
            className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <KeyRound className="h-3.5 w-3.5 text-violet-400" />
                Muse API 入库
              </div>
              <button
                type="button"
                disabled={tokensLoading}
                onClick={() => void refreshTokens()}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${tokensLoading ? 'animate-spin' : ''}`} />
                刷新
              </button>
            </div>

            <p className="font-zh text-[11px] leading-relaxed text-[var(--text-muted)]">
              生成个人专用令牌供 Muse 批量直写生词与摘录到你的云端词库（数据库仅存 SHA-256 哈希，随时可吊销）。
            </p>

            {/* Label Input + Generate / Regenerate Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                maxLength={64}
                value={tokenLabel}
                onChange={(e) => setTokenLabel(e.target.value)}
                placeholder="令牌标签（如 Muse）"
                aria-label="令牌标签"
                className="min-w-[120px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--en-border)] focus:outline-none"
              />
              <button
                type="button"
                disabled={tokenBusy !== null}
                onClick={() => void handleCreateToken()}
                className="inline-flex h-9 shrink-0 items-center justify-center gap-1 rounded-xl bg-[var(--en-accent)] px-3 text-xs font-semibold text-white transition active:scale-95 disabled:opacity-60"
              >
                {tokenBusy === 'create' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                生成令牌
              </button>
              {activeTokens.length > 0 && (
                <button
                  type="button"
                  disabled={tokenBusy !== null}
                  onClick={() => void handleRegenerateToken()}
                  title="生成新令牌并自动吊销旧的有效令牌"
                  className="inline-flex h-9 shrink-0 items-center justify-center gap-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 text-xs font-semibold text-[var(--text-primary)] transition active:scale-95 disabled:opacity-60"
                >
                  {tokenBusy === 'regenerate' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RotateCw className="h-3.5 w-3.5" />
                  )}
                  重新生成
                </button>
              )}
            </div>

            {/* One-Time Plaintext Token Display */}
            {revealedToken && (
              <div
                data-testid="muse-token-reveal"
                className="animate-fade-in space-y-2 rounded-2xl border border-amber-500/45 bg-amber-500/10 p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-1.5 text-[11px] font-semibold text-amber-300">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>只显示这一次，不要发到公开场合（关闭或刷新页面后无法再次查看）</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRevealedToken(null)}
                    aria-label="隐藏明文令牌"
                    className="rounded-lg p-1 text-amber-300/80 hover:text-amber-200"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <code
                    data-testid="muse-token-plaintext"
                    className="font-mono-tech min-w-0 flex-1 overflow-x-auto rounded-xl border border-amber-500/30 bg-[var(--bg-base)] px-2.5 py-2 text-[11px] break-all text-[var(--text-primary)] select-all"
                  >
                    {revealedToken.token}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyRevealedToken()}
                    className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-amber-500 px-3 text-xs font-semibold text-zinc-950 transition active:scale-95"
                  >
                    {copiedToken ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedToken ? '已复制' : '复制'}
                  </button>
                </div>
              </div>
            )}

            {tokensError && (
              <p className="font-zh rounded-xl bg-rose-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-rose-300">
                {tokensError}
              </p>
            )}

            {/* Token List */}
            {tokens.length > 0 ? (
              <div className="space-y-1.5" data-testid="muse-token-list">
                {tokens.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                          {t.label}
                        </span>
                        {t.is_revoked ? (
                          <span className="rounded-full bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                            已吊销
                          </span>
                        ) : (
                          <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-400">
                            有效
                          </span>
                        )}
                      </div>
                      <p className="font-mono-tech mt-0.5 text-[10px] text-[var(--text-muted)]">
                        创建 {formatTokenDateTime(t.created_at)} · 最近使用 {formatTokenDateTime(t.last_used_at)}
                      </p>
                    </div>
                    {!t.is_revoked && (
                      <button
                        type="button"
                        disabled={tokenBusy !== null}
                        onClick={() => void handleRevokeToken(t)}
                        data-testid="revoke-token-btn"
                        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 text-[11px] font-semibold text-rose-400 transition active:scale-95 disabled:opacity-50"
                      >
                        {tokenBusy === t.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Trash2 className="h-3 w-3" />
                        )}
                        吊销
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : !tokensLoading && !tokensError ? (
              <p className="font-zh rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-2 text-center text-[11px] text-[var(--text-muted)]">
                暂无 Muse API 令牌，点击上方「生成令牌」即可创建
              </p>
            ) : null}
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
