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

export class FetchTimeoutError extends Error {
  constructor(message = '响应超时') {
    super(message);
    this.name = 'FetchTimeoutError';
  }
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = 8500,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
    return res;
  } catch (err) {
    if (timedOut || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new FetchTimeoutError('响应超时');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Resilient fetch for APIs behind the dictionary proxy:
 * retries once on transient network/timeout/5xx failures so mobile jitter doesn't trigger instant fallback.
 */
export async function fetchResilient(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = 8500,
  retries: number = 1,
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchWithTimeout(url, init, attempt === 0 ? timeoutMs : timeoutMs + 2000);
      if (res.status >= 500 && attempt < retries) {
        lastErr = new Error(`HTTP ${res.status}`);
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt >= retries) break;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/**
 * Dual-path fetch for CORS-enabled dictionary APIs (Jotoba, Wiktionary, KrDict):
 * - In local Vite dev, uses the local proxy directly.
 * - In production (e.g. GitHub Pages on iPhone), tries direct browser fetch first
 *   (cutting out the overseas Cloudflare hop!) and seamlessly falls back to the Worker proxy
 *   if direct is blocked, CORS-rejected, or times out.
 * - When `staggerRaceMs > 0` (for free public APIs), starts the proxy in parallel if direct
 *   hasn't settled within `staggerRaceMs`, returning whichever path succeeds first.
 */
export async function fetchDualPath(
  directUrl: string,
  proxyUrl: string,
  init: RequestInit = {},
  options: { directTimeoutMs?: number; proxyTimeoutMs?: number; staggerRaceMs?: number } = {},
): Promise<Response> {
  const directTimeoutMs = options.directTimeoutMs ?? 7000;
  const proxyTimeoutMs = options.proxyTimeoutMs ?? 10000;

  if (import.meta.env.DEV) {
    return fetchResilient(proxyUrl, init, proxyTimeoutMs, 1);
  }

  // Optional staggered race for free APIs: fast single request normally, automatic proxy rescue if direct stalls
  if (options.staggerRaceMs && options.staggerRaceMs > 0) {
    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      let failures = 0;
      let lastErr: unknown;
      let proxyStarted = false;

      const finishOk = (res: Response) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(staggerTimer);
        resolve(res);
      };

      const finishErr = (err: unknown) => {
        lastErr = err;
        failures += 1;
        if (!proxyStarted) {
          window.clearTimeout(staggerTimer);
          startProxy();
          return;
        }
        if (failures >= 2 && !settled) {
          settled = true;
          reject(lastErr instanceof Error ? lastErr : new Error(String(lastErr)));
        }
      };

      const startProxy = () => {
        if (proxyStarted || settled) return;
        proxyStarted = true;
        fetchWithTimeout(proxyUrl, init, proxyTimeoutMs)
          .then((r) => (r.ok || r.status === 404 ? finishOk(r) : finishErr(new Error(`HTTP ${r.status}`))))
          .catch(finishErr);
      };

      const staggerTimer = window.setTimeout(startProxy, options.staggerRaceMs);

      fetchWithTimeout(directUrl, init, directTimeoutMs)
        .then((r) => (r.ok || r.status === 404 ? finishOk(r) : finishErr(new Error(`HTTP ${r.status}`))))
        .catch(finishErr);
    });
  }

  // Sequential direct -> proxy fallback (preserves personal API key quota like KrDict)
  try {
    const directRes = await fetchWithTimeout(directUrl, init, directTimeoutMs);
    if (directRes.ok) return directRes;
    throw new Error(`HTTP ${directRes.status}`);
  } catch {
    return fetchWithTimeout(proxyUrl, init, proxyTimeoutMs);
  }
}

export function formatShortFetchError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/响应超时|aborted|timeout/i.test(msg)) return '响应超时';
  if (/Failed to fetch|Load failed|NetworkError/i.test(msg)) return '网络波动';
  if (/HTTP 403/i.test(msg)) return '接口限流';
  if (/HTTP 404/i.test(msg)) return '未收录';
  if (/HTTP 5\d\d/i.test(msg)) return '源站繁忙';
  return msg.length <= 14 ? msg : '暂不可用';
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
