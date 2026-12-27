import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AppSettings } from '../types/vocab';

declare global {
  interface Window {
    TRILEX_SUPABASE_URL?: string;
    TRILEX_SUPABASE_ANON_KEY?: string;
  }
}

export interface ResolvedSupabaseConfig {
  url: string;
  anonKey: string;
  source: 'page-constant' | 'settings' | 'none';
}

/**
 * Guard against accidentally pasting a Supabase service_role or secret key into client code.
 */
export function isForbiddenServiceKey(rawKey: string): boolean {
  const key = rawKey.trim();
  if (!key) return false;
  if (/^sb_secret_/i.test(key)) return true;

  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const json = atob(padded);
      const payload = JSON.parse(json) as { role?: string };
      if (payload.role && payload.role.toLowerCase() === 'service_role') {
        return true;
      }
    } catch {
      // Non-JWT publishable keys (e.g. sb_publishable_...) are allowed
    }
  }
  return false;
}

export function resolveSupabaseConfig(
  settings?: Pick<AppSettings, 'supabaseUrl' | 'supabaseAnonKey'>,
): ResolvedSupabaseConfig {
  const winUrl = typeof window !== 'undefined' ? (window.TRILEX_SUPABASE_URL ?? '').trim() : '';
  const winKey =
    typeof window !== 'undefined' ? (window.TRILEX_SUPABASE_ANON_KEY ?? '').trim() : '';

  const envUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? '';
  const envKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ?? '';

  const settingsUrl = settings?.supabaseUrl?.trim() ?? '';
  const settingsKey = settings?.supabaseAnonKey?.trim() ?? '';

  // Allow settings override if user filled both in UI; otherwise fall back to top-of-page constants / env
  if (settingsUrl && settingsKey) {
    return {
      url: settingsUrl.replace(/\/+$/, ''),
      anonKey: settingsKey,
      source: 'settings',
    };
  }

  const pageUrl = winUrl || envUrl;
  const pageKey = winKey || envKey;
  if (pageUrl && pageKey) {
    return {
      url: pageUrl.replace(/\/+$/, ''),
      anonKey: pageKey,
      source: 'page-constant',
    };
  }

  return {
    url: settingsUrl || pageUrl,
    anonKey: settingsKey || pageKey,
    source: 'none',
  };
}

let cachedClient: SupabaseClient | null = null;
let cachedSignature = '';

export function getSupabaseClient(
  settings?: Pick<AppSettings, 'supabaseUrl' | 'supabaseAnonKey'>,
): { client: SupabaseClient | null; config: ResolvedSupabaseConfig; keyRejected: boolean } {
  const config = resolveSupabaseConfig(settings);
  if (!config.url || !config.anonKey) {
    cachedClient = null;
    cachedSignature = '';
    return { client: null, config, keyRejected: false };
  }

  if (isForbiddenServiceKey(config.anonKey)) {
    cachedClient = null;
    cachedSignature = '';
    return { client: null, config, keyRejected: true };
  }

  const sig = `${config.url}::${config.anonKey}`;
  if (cachedClient && cachedSignature === sig) {
    return { client: cachedClient, config, keyRejected: false };
  }

  cachedClient = createClient(config.url, config.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: 'trilex-supabase-auth',
    },
  });
  cachedSignature = sig;
  return { client: cachedClient, config, keyRejected: false };
}
