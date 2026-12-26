import type { Lang } from '../../types/vocab';
import { speakText } from '../ttsService';

// Default Cloudflare Worker CORS proxy used on static HTTPS hosts (e.g. GitHub Pages on iPhone).
// In local Vite dev, '/api/dict' hits Vite's built-in server.proxy directly.
export const DEFAULT_PROD_DICT_PROXY = 'https://trilex-dict-proxy.martinvicii.workers.dev/api/dict';

export function resolveDictApiBase(customProxyBase?: string): string {
  const trimmed = customProxyBase?.trim();
  if (trimmed) {
    const clean = trimmed.replace(/\/+$/, '');
    return clean.endsWith('/api/dict') ? clean : `${clean}/api/dict`;
  }
  if (import.meta.env.DEV) {
    return '/api/dict';
  }
  return DEFAULT_PROD_DICT_PROXY;
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = 4000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
    return res;
  } finally {
    window.clearTimeout(timer);
  }
}

export function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<\/?[^>]+(>|$)/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

let activeAudioEl: HTMLAudioElement | null = null;

/**
 * Plays real human dictionary audio if available; gracefully falls back to Web Speech API.
 * Designed to be triggered synchronously inside a click/tap handler for iOS Safari compatibility.
 */
export function playDictionaryAudio(
  audioUrls: string[],
  fallbackText: string,
  lang: Lang,
  speechRate: number,
  callbacks?: { onStart?: () => void; onEnd?: () => void; onWarning?: (msg: string) => void },
): void {
  if (activeAudioEl) {
    try {
      activeAudioEl.pause();
      activeAudioEl.currentTime = 0;
    } catch {
      // ignore
    }
    activeAudioEl = null;
  }

  const validUrls = audioUrls.filter((u) => typeof u === 'string' && u.trim().length > 0);
  if (validUrls.length === 0) {
    speakText(fallbackText, lang, speechRate, {
      onStart: callbacks?.onStart,
      onEnd: callbacks?.onEnd,
      onError: callbacks?.onWarning,
    });
    return;
  }

  const tryPlayIndex = (idx: number) => {
    if (idx >= validUrls.length) {
      speakText(fallbackText, lang, speechRate, {
        onStart: callbacks?.onStart,
        onEnd: callbacks?.onEnd,
        onError: callbacks?.onWarning,
      });
      return;
    }

    const audio = new Audio(validUrls[idx]);
    activeAudioEl = audio;
    audio.onplay = () => callbacks?.onStart?.();
    audio.onended = () => {
      if (activeAudioEl === audio) activeAudioEl = null;
      callbacks?.onEnd?.();
    };
    audio.onerror = () => {
      if (activeAudioEl === audio) activeAudioEl = null;
      tryPlayIndex(idx + 1);
    };

    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        if (activeAudioEl === audio) activeAudioEl = null;
        tryPlayIndex(idx + 1);
      });
    }
  };

  tryPlayIndex(0);
}
