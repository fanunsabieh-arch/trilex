import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export interface ToastMessage {
  id: number;
  text: string;
  tone?: 'info' | 'success' | 'warning';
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
      ? 'border-emerald-500/35 bg-[var(--bg-surface)] text-[var(--text-primary)]'
      : toast.tone === 'warning'
        ? 'border-amber-500/40 bg-[var(--bg-surface)] text-[var(--text-primary)]'
        : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]';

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
      className="pointer-events-none fixed inset-x-0 top-3 z-[80] flex justify-center px-4 pt-safe"
    >
      <div
        className={`pointer-events-auto animate-fade-in flex max-w-md items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 shadow-2xl ${toneClass}`}
      >
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconColor}`} />
        <p className="font-zh flex-1 text-[13px] leading-snug">{toast.text}</p>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭提示"
          className="rounded-full p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
