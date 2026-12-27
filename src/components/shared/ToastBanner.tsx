import { AlertCircle, CheckCircle2, Info, RotateCcw, X } from 'lucide-react';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastMessage {
  id: number;
  text: string;
  tone?: 'info' | 'success' | 'warning';
  action?: ToastAction;
}

interface ToastBannerProps {
  toast: ToastMessage | null;
  onDismiss: () => void;
}

export function ToastBanner({ toast, onDismiss }: ToastBannerProps) {
  if (!toast) return null;

  const Icon =
    toast.tone === 'success' ? CheckCircle2 : toast.tone === 'warning' ? AlertCircle : Info;

  const toneClass =
    toast.tone === 'success'
      ? 'border-emerald-500/35 bg-[var(--bg-surface)]/95 text-[var(--text-primary)]'
      : toast.tone === 'warning'
        ? 'border-amber-500/40 bg-[var(--bg-surface)]/95 text-[var(--text-primary)]'
        : 'border-[var(--border-strong)] bg-[var(--bg-surface)]/95 text-[var(--text-primary)]';

  const iconColor =
    toast.tone === 'success'
      ? 'text-emerald-400'
      : toast.tone === 'warning'
        ? 'text-amber-400'
        : 'text-[var(--en-accent)]';

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 z-[80] flex justify-center px-4"
      style={{ bottom: 'calc(max(env(safe-area-inset-bottom, 0px) - 18px, 14px) + 74px)' }}
    >
      <div
        className={`pointer-events-auto animate-fade-in flex w-auto max-w-[min(26rem,calc(100vw-2rem))] items-center gap-2.5 rounded-2xl border px-3.5 py-2.5 shadow-2xl backdrop-blur-xl ${toneClass}`}
      >
        <Icon className={`h-4 w-4 shrink-0 ${iconColor}`} />
        <p className="font-zh text-[13px] leading-snug">{toast.text}</p>
        {toast.action && (
          <button
            type="button"
            onClick={() => {
              toast.action?.onClick();
            }}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-xl border border-[var(--en-border)] bg-[var(--en-soft)] px-2.5 text-xs font-semibold text-[var(--en-accent)] transition active:scale-95"
          >
            <RotateCcw className="h-3 w-3" />
            {toast.action.label}
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭提示"
          className="shrink-0 rounded-full p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
