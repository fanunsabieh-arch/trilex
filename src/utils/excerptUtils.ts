import type { ExcerptItem } from '../types/vocab';

export function getExcerptDisplayTitle(excerpt: Pick<ExcerptItem, 'title' | 'originalText'>): {
  text: string;
  isFallback: boolean;
} {
  const explicit = excerpt.title?.trim();
  if (explicit) {
    return { text: explicit, isFallback: false };
  }
  const firstLine =
    excerpt.originalText
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? excerpt.originalText.trim();
  return { text: firstLine || '无标题摘录', isFallback: true };
}

export function formatExcerptDate(ts: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  const now = new Date(nowMs);
  const sameYear = d.getFullYear() === now.getFullYear();
  const sameDay =
    sameYear && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();

  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');

  if (sameDay) return `今天 ${hh}:${min}`;
  if (sameYear) return `${mm}-${dd}`;
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export type BilingualRow =
  | { kind: 'pair'; original: string; translation: string }
  | { kind: 'spacer' };

export interface BilingualAlignmentResult {
  alignable: boolean;
  rows: BilingualRow[];
}

function trimEdgeEmptyLines(lines: string[]): string[] {
  let start = 0;
  let end = lines.length - 1;
  while (start <= end && lines[start].trim() === '') start += 1;
  while (end >= start && lines[end].trim() === '') end -= 1;
  return lines.slice(start, end + 1);
}

/**
 * Determine whether original text and translation can be aligned line-by-line
 * (e.g. lyrics, subtitles, verse-by-verse articles). Preserves stanza breaks when line counts match.
 */
export function buildBilingualAlignment(
  originalText: string,
  translation?: string,
): BilingualAlignmentResult {
  const cleanTrans = translation?.replace(/\r\n/g, '\n').trim();
  if (!cleanTrans) {
    return { alignable: false, rows: [] };
  }

  const origLines = trimEdgeEmptyLines(originalText.replace(/\r\n/g, '\n').split('\n'));
  const transLines = trimEdgeEmptyLines(cleanTrans.split('\n'));

  if (origLines.length === 0 || transLines.length === 0) {
    return { alignable: false, rows: [] };
  }

  // Case 1: Exact line-by-line structure match (including stanza spacers)
  if (origLines.length === transLines.length) {
    const rows: BilingualRow[] = [];
    for (let i = 0; i < origLines.length; i += 1) {
      const o = origLines[i];
      const t = transLines[i];
      if (o.trim() === '' && t.trim() === '') {
        rows.push({ kind: 'spacer' });
      } else {
        rows.push({ kind: 'pair', original: o, translation: t });
      }
    }
    return { alignable: rows.some((r) => r.kind === 'pair'), rows };
  }

  // Case 2: Matching non-empty line counts (tolerates different blank-line formatting between stanzas)
  const origNonEmpty = origLines.filter((l) => l.trim().length > 0);
  const transNonEmpty = transLines.filter((l) => l.trim().length > 0);
  if (origNonEmpty.length >= 2 && origNonEmpty.length === transNonEmpty.length) {
    const rows: BilingualRow[] = origNonEmpty.map((original, idx) => ({
      kind: 'pair',
      original,
      translation: transNonEmpty[idx],
    }));
    return { alignable: true, rows };
  }

  return { alignable: false, rows: [] };
}
