import type { Lang } from '../../types/vocab';
import { LANG_CONFIG } from '../../utils/langUtils';

interface LangBadgeProps {
  lang: Lang;
  variant?: 'short' | 'native' | 'zh';
  size?: 'xs' | 'sm';
  className?: string;
}

export function LangBadge({
  lang,
  variant = 'short',
  size = 'xs',
  className = '',
}: LangBadgeProps) {
  const cfg = LANG_CONFIG[lang];
  const label =
    variant === 'short' ? cfg.shortLabel : variant === 'native' ? cfg.nativeName : cfg.zhName;

  return (
    <span
      lang={variant === 'native' ? cfg.htmlLang : 'zh-CN'}
      style={{
        color: cfg.accentVar,
        backgroundColor: cfg.softVar,
        borderColor: cfg.borderVar,
      }}
      className={`inline-flex items-center justify-center rounded-md border font-medium leading-none tracking-tight select-none ${
        variant === 'native' ? cfg.fontClass : 'font-zh'
      } ${size === 'xs' ? 'px-1.5 py-1 text-[11px]' : 'px-2 py-1 text-xs'} ${className}`}
    >
      {label}
    </span>
  );
}
