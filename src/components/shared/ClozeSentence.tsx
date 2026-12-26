import type { VocabItem } from '../../types/vocab';
import { LANG_CONFIG, parseClozeSegments, stripClozeMarkers } from '../../utils/langUtils';
import { SpeakButton } from './SpeakButton';

interface ClozeSentenceProps {
  sentence: string;
  item: Pick<VocabItem, 'term' | 'lang' | 'meta'>;
  masked?: boolean;
  translation?: string;
  source?: string;
  showTranslation?: boolean;
  speechRate?: number;
  allowSpeak?: boolean;
  onSpeakWarning?: (msg: string) => void;
  size?: 'md' | 'lg';
}

export function ClozeSentence({
  sentence,
  item,
  masked = false,
  translation,
  source,
  showTranslation = true,
  speechRate = 0.95,
  allowSpeak = false,
  onSpeakWarning,
  size = 'md',
}: ClozeSentenceProps) {
  const cfg = LANG_CONFIG[item.lang];
  const segments = parseClozeSegments(sentence, item);
  const cleanText = stripClozeMarkers(sentence);

  return (
    <div className="space-y-1.5">
      <div className="flex items-start justify-between gap-2.5">
        <p
          lang={cfg.htmlLang}
          className={`${cfg.fontClass} flex-1 tracking-normal text-[var(--text-primary)] ${
            size === 'lg' ? 'text-[21px] leading-[1.75] sm:text-[23px]' : 'text-[15px] leading-relaxed'
          }`}
        >
          {segments.map((seg, idx) => {
            if (!seg.isCloze) {
              return <span key={idx}>{seg.text}</span>;
            }
            if (masked) {
              return (
                <span
                  key={idx}
                  style={{
                    borderColor: cfg.borderVar,
                    backgroundColor: cfg.softVar,
                    color: cfg.accentVar,
                  }}
                  className="mx-0.5 inline-flex min-w-[3.2rem] items-center justify-center rounded-md border border-dashed px-2 py-0.5 align-baseline font-mono-tech text-[0.82em] font-semibold tracking-widest select-none"
                >
                  ····
                </span>
              );
            }
            return (
              <mark
                key={idx}
                style={{
                  backgroundColor: cfg.softVar,
                  color: cfg.accentVar,
                  borderBottomColor: cfg.accentVar,
                }}
                className="rounded px-1 py-0.5 font-semibold border-b-[1.5px]"
              >
                {seg.text}
              </mark>
            );
          })}
        </p>

        {allowSpeak && !masked && (
          <SpeakButton
            text={cleanText}
            lang={item.lang}
            rate={speechRate}
            size="sm"
            onWarning={onSpeakWarning}
            className="mt-0.5"
          />
        )}
      </div>

      {(showTranslation && translation) || source ? (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--text-secondary)]">
          {showTranslation && translation && <span className="font-zh">{translation}</span>}
          {source && (
            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
              {source}
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}
