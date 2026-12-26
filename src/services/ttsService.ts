import type { Lang } from '../types/vocab';
import { LANG_CONFIG } from '../utils/langUtils';

export interface VoiceDiagnostic {
  lang: Lang;
  bcp47: string;
  available: boolean;
  voiceCount: number;
  selectedVoiceName: string | null;
}

export interface SpeakCallbacks {
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
}

// Preferred high-quality voice name fragments (prioritizing iOS Enhanced/Siri voices & macOS/Chrome clear voices)
const PREFERRED_VOICE_PATTERNS: Record<Lang, string[]> = {
  ja: ['kyoko', 'o-ren', 'hattori', 'otoya', 'google 日本語', 'nanami', 'haruka'],
  en: ['samantha', 'ava', 'allison', 'alex', 'siri', 'google us english', 'aria', 'daniel'],
  ko: ['yuna', 'sora', 'siri', 'google 한국의', 'sunhi', 'heami'],
};

let cachedVoices: SpeechSynthesisVoice[] = [];
let listenersBound = false;

function refreshVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return [];
  }
  const voices = window.speechSynthesis.getVoices();
  if (voices.length > 0) {
    cachedVoices = voices;
  }
  return cachedVoices;
}

export function initSpeechVoices(onUpdated?: () => void): () => void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return () => {};
  }
  refreshVoices();

  const handler = () => {
    refreshVoices();
    onUpdated?.();
  };

  if (!listenersBound) {
    listenersBound = true;
    window.speechSynthesis.addEventListener?.('voiceschanged', handler);
  } else if (onUpdated) {
    window.speechSynthesis.addEventListener?.('voiceschanged', handler);
  }

  return () => {
    window.speechSynthesis.removeEventListener?.('voiceschanged', handler);
  };
}

export function isSpeechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

export function selectBestVoice(lang: Lang): SpeechSynthesisVoice | null {
  const voices = refreshVoices();
  if (voices.length === 0) return null;

  const targetBcp47 = LANG_CONFIG[lang].bcp47.toLowerCase();
  const shortPrefix = lang.toLowerCase();

  // Filter voices matching language prefix (ja, en, ko)
  const matching = voices.filter((v) => {
    const vLang = v.lang.replace('_', '-').toLowerCase();
    return vLang === targetBcp47 || vLang.startsWith(`${shortPrefix}-`) || vLang === shortPrefix;
  });

  if (matching.length === 0) return null;

  const preferredPatterns = PREFERRED_VOICE_PATTERNS[lang];

  const scored = matching.map((v) => {
    let score = 0;
    const name = v.name.toLowerCase();
    const vLang = v.lang.replace('_', '-').toLowerCase();

    // Exact locale match (e.g. en-US over en-GB)
    if (vLang === targetBcp47) score += 25;
    // Prefer local/offline iOS voices over network voices that fail offline
    if (v.localService) score += 20;
    // Prefer Enhanced / Premium iOS voices
    if (name.includes('enhanced') || name.includes('premium') || name.includes('natural')) score += 35;
    // Match preferred voice list
    const prefIdx = preferredPatterns.findIndex((p) => name.includes(p));
    if (prefIdx !== -1) score += 40 - prefIdx * 3;
    // Avoid novelty voices on iOS/macOS
    if (/albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox/.test(name)) {
      score -= 100;
    }
    return { voice: v, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.voice ?? null;
}

export function getVoiceDiagnostics(): VoiceDiagnostic[] {
  const voices = refreshVoices();
  return (['ja', 'en', 'ko'] as Lang[]).map((lang) => {
    const bcp47 = LANG_CONFIG[lang].bcp47;
    const matching = voices.filter((v) => {
      const vLang = v.lang.replace('_', '-').toLowerCase();
      return vLang === bcp47.toLowerCase() || vLang.startsWith(`${lang}-`) || vLang === lang;
    });
    const best = selectBestVoice(lang);
    return {
      lang,
      bcp47,
      available: matching.length > 0,
      voiceCount: matching.length,
      selectedVoiceName: best?.name ?? null,
    };
  });
}

export function stopSpeaking(): void {
  if (!isSpeechSupported()) return;
  try {
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      window.speechSynthesis.cancel();
    }
  } catch {
    // Ignore iOS Safari cancel race conditions
  }
}

/**
 * Speak text using Web Speech API.
 * CRITICAL FOR iOS SAFARI: Must be invoked synchronously inside a user tap/click handler!
 */
export function speakText(
  text: string,
  lang: Lang,
  rate: number = 0.95,
  callbacks?: SpeakCallbacks,
): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;

  if (!isSpeechSupported()) {
    callbacks?.onError?.('当前浏览器不支持 Web Speech 语音合成');
    return false;
  }

  const synth = window.speechSynthesis;
  const bcp47 = LANG_CONFIG[lang].bcp47;
  const voices = refreshVoices();
  const voice = selectBestVoice(lang);

  // If voices list has loaded and there is genuinely no voice for this language, warn gently but still attempt lang fallback
  const missingVoiceWarning =
    voices.length > 0 && !voice
      ? `未检测到 ${LANG_CONFIG[lang].zhName} (${bcp47}) 语音包。在 iOS「设置 → 辅助功能 → 朗读内容 → 声音」下载对应语言后即可朗读。`
      : null;

  try {
    // Only cancel if currently active; avoiding unconditional cancel improves iOS reliability
    if (synth.speaking || synth.pending) {
      synth.cancel();
    }

    const utterance = new SpeechSynthesisUtterance(cleaned);
    utterance.lang = bcp47;
    utterance.rate = Math.max(0.5, Math.min(1.5, rate));
    utterance.pitch = 1;
    if (voice) {
      utterance.voice = voice;
    }

    utterance.onstart = () => callbacks?.onStart?.();
    utterance.onend = () => callbacks?.onEnd?.();
    utterance.onerror = (event) => {
      // 'interrupted' or 'canceled' happens normally when tapping a new word rapidly
      if (event.error === 'interrupted' || event.error === 'canceled') {
        callbacks?.onEnd?.();
        return;
      }
      callbacks?.onError?.(
        missingVoiceWarning ??
          `朗读失败 (${event.error})。请确认设备未静音且已安装 ${LANG_CONFIG[lang].zhName} 系统语音包。`,
      );
    };

    synth.speak(utterance);

    if (missingVoiceWarning) {
      callbacks?.onError?.(missingVoiceWarning);
    }
    return true;
  } catch {
    callbacks?.onError?.('语音播报被浏览器拦截，请点击按钮重试。');
    return false;
  }
}
