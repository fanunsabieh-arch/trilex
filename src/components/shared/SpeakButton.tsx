import { Volume2 } from 'lucide-react';
import { useState } from 'react';
import { speakText } from '../../services/ttsService';
import type { Lang } from '../../types/vocab';
import { LANG_CONFIG } from '../../utils/langUtils';

interface SpeakButtonProps {
  text: string;
  lang: Lang;
  rate: number;
  size?: 'sm' | 'md';
  label?: string;
  onWarning?: (msg: string) => void;
  className?: string;
}

export function SpeakButton({
  text,
  lang,
  rate,
  size = 'md',
  label,
  onWarning,
  className = '',
}: SpeakButtonProps) {
  const [speaking, setSpeaking] = useState(false);
  const cfg = LANG_CONFIG[lang];

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    // Synchronous invocation inside click handler for iOS Safari audio unlock
    speakText(text, lang, rate, {
      onStart: () => setSpeaking(true),
      onEnd: () => setSpeaking(false),
      onError: (msg) => {
        setSpeaking(false);
        onWarning?.(msg);
      },
    });
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={label ?? `朗读 ${LANG_CONFIG[lang].zhName}`}
      style={
        speaking
          ? { color: cfg.accentVar, borderColor: cfg.borderVar, backgroundColor: cfg.softVar }
          : undefined
      }
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition active:scale-95 hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] ${
        size === 'sm' ? 'h-8 min-w-8 px-2.5 text-xs' : 'h-10 min-w-10 px-3 text-sm'
      } ${className}`}
    >
      <Volume2 className={`${size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'} ${speaking ? 'animate-pulse' : ''}`} />
      {label && <span className="font-medium">{label}</span>}
    </button>
  );
}
