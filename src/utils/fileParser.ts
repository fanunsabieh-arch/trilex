import type { Lang } from '../types/vocab';
import { detectLanguage } from './langUtils';

export interface ParsedImportFile {
  fileName: string;
  sourceName: string;
  cleanedText: string;
  originalLineCount: number;
  detectedLang: Lang | null;
  truncated: boolean;
}

const MAX_IMPORT_CHARS = 3800;

/**
 * Cleans .srt / .vtt subtitle files, .lrc lyrics, .csv/.tsv, and .txt/.md documents
 * into crisp deduplicated prose lines ready for AI vocabulary extraction.
 */
export function cleanDocumentText(raw: string, fileName: string = ''): string {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  let text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  if (ext === 'vtt') {
    text = text.replace(/^WEBVTT[^\n]*\n/i, '');
    text = text.replace(/^NOTE[\s\S]*?(?=\n\n|$)/gm, '');
  }

  if (ext === 'srt' || ext === 'vtt') {
    // Remove timestamp lines like 00:01:23,450 --> 00:01:26,100
    text = text.replace(/^\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}\s*-->.*$/gm, '');
    // Remove pure cue index numbers
    text = text.replace(/^\s*\d+\s*$/gm, '');
    // Remove HTML / ASS formatting tags
    text = text.replace(/\{\\[^}]*\}/g, '').replace(/<[^>]+>/g, '');
  }

  if (ext === 'lrc') {
    // Strip [mm:ss.xx] lyric timestamps and [ti:...]/[ar:...] metadata tags
    text = text.replace(/^\[(?:ti|ar|al|by|offset):[^\]]*\]$/gim, '');
    text = text.replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, '');
  }

  if (ext === 'md') {
    // Strip code fences and markdown link URLs while keeping readable text
    text = text.replace(/```[\s\S]*?```/g, '');
    text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
    text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    text = text.replace(/^#{1,6}\s+/gm, '');
  }

  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  // Deduplicate adjacent identical subtitle lines (common in YouTube auto-VTT!)
  const deduped: string[] = [];
  for (const line of lines) {
    if (deduped[deduped.length - 1] !== line) {
      deduped.push(line);
    }
  }

  return deduped.join('\n');
}

export function detectDominantLang(text: string): Lang | null {
  const sample = text.slice(0, 1200);
  const hangulCount = (sample.match(/[\uAC00-\uD7AF]/g) ?? []).length;
  const kanaCount = (sample.match(/[\u3040-\u309F\u30A0-\u30FF]/g) ?? []).length;
  const latinCount = (sample.match(/[A-Za-z]/g) ?? []).length;

  if (hangulCount >= 4 && hangulCount >= kanaCount) return 'ko';
  if (kanaCount >= 3) return 'ja';
  if (latinCount >= 12 && latinCount > hangulCount * 2 && latinCount > kanaCount * 2) return 'en';
  return detectLanguage(sample, { defaultKanjiToJa: true });
}

export async function parseImportedFile(file: File): Promise<ParsedImportFile> {
  const raw = await file.text();
  const cleaned = cleanDocumentText(raw, file.name);
  const truncated = cleaned.length > MAX_IMPORT_CHARS;
  const finalText = truncated ? cleaned.slice(0, MAX_IMPORT_CHARS) : cleaned;
  const sourceName = file.name.replace(/\.[^.]+$/, '').slice(0, 28);

  return {
    fileName: file.name,
    sourceName,
    cleanedText: finalText,
    originalLineCount: cleaned.split('\n').filter(Boolean).length,
    detectedLang: detectDominantLang(finalText),
    truncated,
  };
}
